// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AGENT_MISSING, agentCall, agentScript } from '../src/annotate-agent.ts';

type Rect = [number, number, number, number];
type ReportIntersection = (entries: { intersectionRect: DOMRect }[]) => void;
const rects = new Map<Element, Rect>();
const intersections = new Map<Element, Rect>();
let atPoint: (x: number, y: number) => Element | null = () => null;

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
  // A classic 15px scrollbar on the right; none at the bottom.
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 785,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    configurable: true,
    value: 600,
  });
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: (x: number, y: number) => atPoint(x, y),
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [x, y, width, height] = rects.get(this) ?? [0, 0, 0, 0];
    return new DOMRect(x, y, width, height);
  });
  // jsdom has no layout engine. These rectangles are the browser's painted intersections.
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly notify: ReportIntersection;
      constructor(notify: ReportIntersection) {
        this.notify = notify;
      }
      observe(target: Element) {
        const clip = intersections.get(target);
        const intersectionRect = clip ? new DOMRect(...clip) : target.getBoundingClientRect();
        queueMicrotask(() => this.notify([{ intersectionRect }]));
      }
      disconnect() {}
    },
  );
  (globalThis as { CSS?: unknown }).CSS = {
    supports: (property: string, value: string) =>
      value.startsWith('var(') ||
      (property === 'color' || property.endsWith('-color')
        ? /^(#|rgb|red|blue)/.test(value)
        : /^-?\d+(\.\d+)?(px|rem|em|%)$|^(bold|center|none|block|flex|solid|relative)$/.test(
            value,
          )),
  };
});

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'styleSheets');
  rects.clear();
  intersections.clear();
  vi.unstubAllGlobals();
  atPoint = () => null;
  delete (window as { __corralAnnotate?: unknown }).__corralAnnotate;
  delete (window as { __corralAnnotateAgent?: unknown }).__corralAnnotateAgent;
  vi.restoreAllMocks();
});

function call(op: string, args: Record<string, unknown> = {}) {
  // biome-ignore lint/security/noGlobalEval: Execute only our fixed agent script against the test DOM.
  return window.eval(agentScript(op as never, args as never));
}

function page(html: string, layout: Record<string, Rect>) {
  document.body.innerHTML = html;
  for (const [selector, rect] of Object.entries(layout)) {
    const element = document.querySelector(selector);
    if (!element) throw new Error(selector);
    rects.set(element, rect);
  }
}

it('hover names the element under the pointer and refuses the page itself and frames', () => {
  page(
    '<main id="m"><button class="pay primary" aria-label="Pay now">Pay</button><p id="p">Hello</p><iframe id="f"></iframe></main>',
    {
      button: [10, 20, 120, 32],
      '#p': [10, 60, 100.4, 19.6],
      '#f': [0, 100, 300, 150],
      '#m': [0, 0, 800, 600],
    },
  );
  const button = document.querySelector('button');
  atPoint = () => button;
  expect(call('hover', { x: 15, y: 25 })).toEqual({
    label: 'button.pay 120×32',
    name: 'Pay now',
    box: { x: 10, y: 20, width: 120, height: 32 },
  });
  atPoint = () => document.getElementById('p');
  expect(call('hover', { x: 15, y: 65 })).toMatchObject({ label: 'p 100×20', name: null });
  for (const element of [
    document.body,
    document.documentElement,
    document.getElementById('f'),
    null,
  ]) {
    atPoint = () => element;
    expect(call('hover', { x: 1, y: 1 })).toBeNull();
  }
  // Nothing of it in the page area.
  rects.set(button as Element, [-200, -100, 120, 32]);
  atPoint = () => button;
  expect(call('hover', { x: 1, y: 1 })).toBeNull();
});

it('a pick reads what a send carries, keeps the element by its id until released', async () => {
  page(
    '<form id="f" class="checkout"><label>Card <input id="card" value="4111 1111"></label><textarea>note-secret</textarea><b>Total</b></form><p id="other">Other</p>',
    {
      '#f': [0, 0, 400, 200],
      '#card': [10, 45, 200, 30],
      b: [10, 50, 60, 20],
      '#other': [0, 300, 100, 20],
    },
  );
  atPoint = () => document.getElementById('f');
  const pick = await call('pick', { x: 5, y: 5, pickId: 'g1-p1' });
  expect(pick).toMatchObject({
    pickId: 'g1-p1',
    label: 'form.checkout 400×200',
    element: {
      tag: 'form',
      role: null,
      selector: 'form:nth-of-type(1)',
      bounds: { x: 0, y: 0, width: 400, height: 200 },
    },
    screenshotAllowed: false,
  });
  expect(pick.element.text).toContain('Total');
  expect(pick.element.text).not.toMatch(/4111|note-secret/);
  expect(Object.keys(pick.element.styles)).toEqual([
    'font-size',
    'font-weight',
    'line-height',
    'letter-spacing',
    'text-align',
    'color',
    'background-color',
    'border-color',
    'border-width',
    'border-style',
    'border-radius',
    'opacity',
    'margin',
    'padding',
    'display',
    'width',
    'height',
    'position',
  ]);
  expect(call('frame', { pointer: null, ids: ['g1-p1', 'g1-p9'] })).toEqual({
    hover: null,
    boxes: { 'g1-p1': { x: 0, y: 0, width: 400, height: 200 }, 'g1-p9': null },
    // The scroll area without the scrollbar: the root's client size.
    view: { width: 785, height: 600 },
  });
  // A field elsewhere on screen over the element's part also stops the screenshot.
  atPoint = () => document.querySelector('b');
  const bold = await call('pick', { x: 12, y: 52, pickId: 'g1-p2' });
  expect(bold.screenshotAllowed).toBe(false);
  // Moved below it: no longer over it.
  rects.set(document.getElementById('card') as Element, [10, 100, 200, 30]);
  expect(await call('shot', { pickId: 'g1-p2' })).toEqual({
    bounds: { x: 10, y: 50, width: 60, height: 20 },
    safe: true,
    selector: ':root > :nth-child(2) > :nth-child(1) > :nth-child(3)',
  });
  // Not drawn now (display: none): no box to mark.
  rects.set(document.getElementById('f') as Element, [0, 0, 0, 0]);
  expect(call('frame', { pointer: null, ids: ['g1-p1'] }).boxes['g1-p1']).toBeNull();
  rects.set(document.getElementById('f') as Element, [0, 0, 400, 200]);
  call('release', { pickId: 'g1-p1' });
  expect(call('frame', { pointer: null, ids: ['g1-p1'] }).boxes['g1-p1']).toBeNull();
  // Gone from the page: no box, no shot.
  document.querySelector('b')?.remove();
  expect(await call('shot', { pickId: 'g1-p2' })).toBeNull();
  expect(await call('pick', { x: 1, y: 1, pickId: 'g1-p3' })).toBeNull();
});

it('only the portion visible through the scroller can be captured, checked again at send', async () => {
  page('<section style="overflow:auto"><button>Item</button></section>', {
    section: [16, 80, 200, 100],
    button: [8, 68, 120, 30],
  });
  const button = document.querySelector('button');
  if (!button) throw new Error('missing test button');
  atPoint = () => button;
  intersections.set(button, [16, 80, 112, 18]);
  const pickId = 'item';
  const pick = await call('pick', { x: 20, y: 85, pickId });
  expect(pick.element.bounds).toEqual({ x: 16, y: 80, width: 112, height: 18 });
  intersections.set(button, [16, 80, 112, 6]);
  expect(await call('shot', { pickId })).toMatchObject({
    bounds: { x: 16, y: 80, width: 112, height: 6 },
    safe: true,
  });
  intersections.set(button, [0, 0, 0, 0]);
  expect(await call('shot', { pickId })).toBeNull();
});

it("fields Corral can't look into stop the screenshot too: a frame's, an open shadow root's", async () => {
  page(
    '<section id="pay"><iframe id="card"></iframe></section><section id="host-box"><x-field id="host"></x-field></section><section id="plain"><input type="hidden" value="csrf">Plain</section>',
    {
      '#pay': [0, 0, 300, 100],
      '#card': [0, 0, 300, 50],
      '#host-box': [0, 200, 300, 100],
      '#host': [0, 200, 300, 40],
      '#plain': [0, 400, 300, 100],
    },
  );
  const host = document.getElementById('host') as HTMLElement;
  const inner = document.createElement('input');
  host.attachShadow({ mode: 'open' }).append(inner);
  rects.set(inner, [0, 200, 300, 40]);
  const shot = async (selector: string, pickId: string) => {
    atPoint = () => document.querySelector(selector);
    return (await call('pick', { x: 1, y: 1, pickId })).screenshotAllowed;
  };
  expect(await shot('#pay', 'g1-p1')).toBe(false);
  expect(await shot('#host-box', 'g1-p2')).toBe(false);
  // A hidden input shows nothing on screen.
  expect(await shot('#plain', 'g1-p3')).toBe(true);
});

it('the keyboard walks parent, first child and siblings, skipping what cannot be picked', async () => {
  page(
    '<section id="s"><div id="a"><span id="a1">a1</span></div><iframe id="frame"></iframe><div id="hidden"></div><div id="c">c</div></section>',
    {
      '#s': [0, 0, 800, 600],
      '#a': [0, 0, 200, 100],
      '#a1': [0, 0, 50, 20],
      '#frame': [0, 120, 200, 100],
      '#c': [0, 300, 200, 100],
    },
  );
  atPoint = (x, y) => (x === 400 && y === 300 ? document.getElementById('a') : null);
  const id = (target: { label: string } | null) => target?.label.split(' ')[0];
  // No outline yet: the first key puts it on the element at the page area's centre.
  expect(id(call('walk', { direction: 'down' }))).toBe('div');
  expect(id(call('walk', { direction: 'down' }))).toBe('span');
  expect(call('walk', { direction: 'down' })).toBeNull(); // no child: nothing happens
  expect(id(call('walk', { direction: 'up' }))).toBe('div');
  // → skips the frame and the element with nothing on screen.
  expect(call('walk', { direction: 'right' })).toMatchObject({ box: { y: 300 } });
  expect(call('walk', { direction: 'right' })).toBeNull();
  expect(call('walk', { direction: 'left' })).toMatchObject({ box: { y: 0, width: 200 } });
  expect(id(call('walk', { direction: 'up' }))).toBe('section');
  expect(call('walk', { direction: 'up' })).toBeNull(); // just under body
  // The outline scrolled out of the page area: the next key starts at the centre again.
  rects.set(document.getElementById('s') as Element, [0, -900, 800, 600]);
  expect(call('walk', { direction: 'left' })).toMatchObject({ box: { y: 0, width: 200 } });
  rects.set(document.getElementById('s') as Element, [0, 0, 800, 600]);
  expect(id(call('walk', { direction: 'up' }))).toBe('section');
  // Enter picks the outline.
  expect(await call('pick', { outline: true, pickId: 'g1-p1' })).toMatchObject({
    label: 'section 800×600',
  });
});

it('the keys move on from what the pointer last moved onto, and a still pointer keeps the walked outline', () => {
  page('<ul><li id="one">one</li><li id="two">two</li><li id="three">three</li></ul>', {
    ul: [0, 0, 800, 600],
    '#one': [0, 0, 100, 20],
    '#two': [0, 20, 100, 20],
    '#three': [0, 40, 100, 20],
  });
  atPoint = (_x, y) =>
    y < 20 ? document.getElementById('one') : y < 40 ? document.getElementById('two') : null;
  const at = (target: { box: { y: number } } | null) => target?.box.y;
  call('frame', { pointer: { x: 5, y: 25 }, ids: [] });
  expect(at(call('walk', { direction: 'right' }))).toBe(40);
  // The pointer hasn't left #two: the outline stays where the key put it.
  call('frame', { pointer: { x: 5, y: 26 }, ids: [] });
  expect(at(call('walk', { direction: 'left' }))).toBe(20);
  expect(at(call('walk', { direction: 'left' }))).toBe(0);
  expect(at(call('walk', { direction: 'right' }))).toBe(20);
  // The pointer moves onto another element: the keys go on from there.
  call('frame', { pointer: { x: 5, y: 5 }, ids: [] });
  expect(at(call('walk', { direction: 'right' }))).toBe(20);
  // Onto nothing: no outline anywhere, so the next key starts at the centre (nothing there).
  call('frame', { pointer: { x: 5, y: 500 }, ids: [] });
  expect(call('walk', { direction: 'left' })).toBeNull();
});

it('hover detail reads only the current element and scans readable root tokens once per generation', () => {
  page(
    '<input type="password" value="secret-field" title="secret-title" data-key="secret-key" style="margin:0 16px; padding:8px 12px; border:1px solid; border-radius:8px; font-size:16px; line-height:24px; font-weight:500; color:#1a1a1a; background-color:rgb(255, 255, 255)">',
    { input: [20, 20, 120, 40] },
  );
  const style = document.createElement('style');
  style.textContent = `:root { --text-primary:#1a1a1a; --paper: #fff; --white:rgb(255, 255, 255);
    --gap: 8px; --secret: url(https://secret.example); --긴이름:16px; --${'a'.repeat(99)}:24px }`;
  document.head.append(style);
  const readRules = vi.fn(() => style.sheet?.cssRules);
  const denied = {
    get cssRules() {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  Object.defineProperty(document, 'styleSheets', {
    configurable: true,
    value: [
      denied,
      {
        get cssRules() {
          return readRules();
        },
      },
    ],
  });
  const input = document.querySelector('input') as HTMLInputElement;
  atPoint = () => input;
  const frame = () => call('frame', { pointer: { x: 24, y: 24 }, ids: [] }).hover;
  const first = frame();
  expect(frame().hoverId).toEqual(first.hoverId);
  expect(readRules).not.toHaveBeenCalled();
  const attributes = vi.spyOn(input, 'getAttribute');
  const value = vi.spyOn(input, 'value', 'get');
  const detail = call('hoverDetail', { hoverId: first.hoverId, generation: 1 });
  expect(attributes).not.toHaveBeenCalled();
  expect(value).not.toHaveBeenCalled();
  expect(detail).toEqual({
    bands: true,
    margin: [0, 16, 0, 16],
    border: [1, 1, 1, 1],
    padding: [8, 12, 8, 12],
    radius: [8, 8, 8, 8],
    fontSize: 16,
    lineHeight: 24,
    fontWeight: 500,
    color: '#1a1a1a',
    background: '#ffffff',
    tokens: { '#1a1a1a': '--text-primary', '8px': '--gap' },
  });
  const next = input.cloneNode() as HTMLInputElement;
  next.style.padding = '1px';
  input.after(next);
  rects.set(next, [20, 20, 120, 40]);
  atPoint = () => next;
  expect(call('hoverDetail', { hoverId: first.hoverId, generation: 1 })).toBeNull();
  const other = frame();
  expect(other.label).toBe(first.label);
  expect(other.hoverId).not.toBe(first.hoverId);
  expect(call('hoverDetail', { hoverId: first.hoverId, generation: 1 })).toBeNull();
  expect(call('hoverDetail', { hoverId: other.hoverId, generation: 1 }).padding).toEqual([
    1, 1, 1, 1,
  ]);
  expect(readRules).toHaveBeenCalledTimes(1);
  call('clear');
  expect(call('hoverDetail', { hoverId: other.hoverId, generation: 1 })).toBeNull();
  const walked = call('walk', { direction: 'down' });
  expect(call('hoverDetail', { hoverId: walked.hoverId, generation: 2 }).color).toBe('#1a1a1a');
  expect(readRules).toHaveBeenCalledTimes(2);
});

it('the box model keeps numbers but suppresses misleading bands and rejects out-of-range lengths', () => {
  page(
    '<section><span style="padding:2px 4px; margin:-4px 0; display:inline">item</span></section>',
    {
      span: [10, 10, 100, 24],
    },
  );
  const span = document.querySelector('span') as HTMLSpanElement;
  atPoint = () => span;
  const { hoverId } = call('frame', { pointer: { x: 15, y: 15 }, ids: [] }).hover;
  const detail = () => call('hoverDetail', { hoverId, generation: 1 });
  expect(detail()).toMatchObject({ bands: false, margin: [-4, 0, -4, 0], padding: [2, 4, 2, 4] });
  span.style.margin = '0';
  const rects = vi
    .spyOn(span, 'getClientRects')
    .mockReturnValue([new DOMRect(), new DOMRect()] as unknown as DOMRectList);
  expect(detail().bands).toBe(false);
  rects.mockRestore();
  const parent = span.parentElement as HTMLElement;
  parent.style.transform = 'rotate(15deg)';
  expect(detail().bands).toBe(false);
  parent.style.transform = 'none';
  span.style.transform = 'scale(2)';
  expect(detail().bands).toBe(false);
  span.style.transform = 'none';
  expect(detail().bands).toBe(true);
  span.style.padding = '100001px';
  expect(detail()).toBeNull();
});

it("the style view opens with the pick's values now and :root's colours and lengths from readable sheets, by name", async () => {
  page('<p id="p">p</p>', { '#p': [0, 0, 100, 20] });
  atPoint = () => document.getElementById('p');
  await call('pick', { x: 1, y: 1, pickId: 'g1-p1' });
  const style = document.createElement('style');
  style.textContent =
    ':root { --space-2: 8px; --brand: #0055ff; --font: Inter } @media (min-width: 1px) { :root { --accent: red } } .x { --not-root: 1px }';
  document.head.append(style);
  const computed = {
    '--space-2': ' 8px',
    '--brand': ' #0055ff',
    '--accent': 'red',
    '--font': ' Inter',
    '--not-root': '1px',
  };
  vi.spyOn(window, 'getComputedStyle').mockImplementation(
    () =>
      ({
        getPropertyValue: (name: string) => computed[name as keyof typeof computed] ?? '',
      }) as CSSStyleDeclaration,
  );
  // A sheet from another origin cannot be read; it is skipped without an error.
  const foreign = {
    get cssRules(): CSSRuleList {
      throw new DOMException('denied', 'SecurityError');
    },
  };
  Object.defineProperty(document, 'styleSheets', {
    configurable: true,
    value: [foreign, style.sheet],
  });
  const inspected = call('inspect', { pickId: 'g1-p1' });
  expect(inspected.tokens).toEqual({
    colors: [
      { name: '--accent', value: 'red' },
      { name: '--brand', value: '#0055ff' },
    ],
    lengths: [{ name: '--space-2', value: '8px' }],
  });
  expect(Object.keys(inspected.styles)).toHaveLength(18);
  expect(call('inspect', { pickId: 'g1-p9' })).toBeNull();
});

it("a preview rule's selector matches the picked element alone; a value the page refuses is invalid", async () => {
  page('<ul><li>one</li><li class="two">two</li><li>three</li></ul><ul><li>other</li></ul>', {
    '.two': [0, 20, 100, 20],
  });
  atPoint = () => document.querySelector('.two');
  await call('pick', { x: 1, y: 21, pickId: 'g1-p1' });
  const rule = call('rule', { pickId: 'g1-p1', property: 'color', value: 'var(--brand)' });
  const matched = document.querySelectorAll(rule.selector);
  expect(matched).toHaveLength(1);
  expect(matched[0]).toBe(document.querySelector('.two'));
  expect(call('rule', { pickId: 'g1-p1', property: 'color', value: 'not a colour' })).toBe(
    'invalid',
  );
  expect(call('rule', { pickId: 'g1-p9', property: 'color', value: 'red' })).toBeNull();
});

it('only fixed operations run, with plain arguments', () => {
  expect(() => agentScript('eval' as never, {} as never)).toThrow();
  expect(() => agentScript('hover', { x: Number.NaN, y: 1 } as never)).toThrow();
  expect(() => agentScript('hover', { x: '1); alert(1' } as never)).toThrow();
  expect(() => agentScript('pick', { pickId: "x'); alert(1); ('", x: 1, y: 1 } as never)).toThrow();
  expect(() => agentScript('walk', { direction: 'sideways' } as never)).toThrow();
  expect(() =>
    agentScript('rule', { pickId: 'g1-p1', property: 'content', value: 'x' } as never),
  ).toThrow();
  for (const value of [
    'red; } body { display: none',
    'red !important',
    'url("x")',
    '',
    'a'.repeat(201),
  ])
    expect(() => agentScript('rule', { pickId: 'g1-p1', property: 'color', value })).toThrow();
  // Arguments go in as a JSON literal, and only the known ones.
  expect(
    agentScript('frame', { pointer: { x: 1, y: 2 }, ids: ['g1-p1'], code: 'alert(1)' } as never),
  ).toMatch(/\)\("frame",\{"pointer":\{"x":1,"y":2\},"ids":\["g1-p1"\]\}\)$/);
});

it('after the first call a document answers short calls; a new document asks for the agent again', () => {
  const short = (op: string, args: Record<string, unknown> = {}) =>
    // biome-ignore lint/security/noGlobalEval: Execute only our fixed agent script against the test DOM.
    window.eval(agentCall(op as never, args as never));
  expect(short('probe')).toBe(AGENT_MISSING);
  expect(call('probe')).toBe(true);
  expect(short('probe')).toBe(true);
  expect(agentCall('probe', {} as never).length).toBeLessThan(120);
  expect(() => agentCall('pick', { pickId: 'x y', x: 1, y: 1 } as never)).toThrow();
  delete (window as { __corralAnnotateAgent?: unknown }).__corralAnnotateAgent;
  expect(short('probe')).toBe(AGENT_MISSING);
});

it('mode end forgets the outline and keeps the picks; a same-document move forgets both', async () => {
  page('<p id="a">a</p>', { '#a': [0, 0, 100, 20] });
  atPoint = () => document.getElementById('a');
  await call('pick', { x: 1, y: 1, pickId: 'g1-p1' });
  call('reset');
  expect(call('frame', { pointer: null, ids: ['g1-p1'] }).boxes['g1-p1']).not.toBeNull();
  atPoint = () => null;
  expect(call('walk', { direction: 'up' })).toBeNull(); // the outline went: the centre, nothing there
  call('clear');
  expect(call('frame', { pointer: null, ids: ['g1-p1'] }).boxes['g1-p1']).toBeNull();
});

it('too much to check for fields means no screenshot', async () => {
  page('<section id="s">x</section>', { '#s': [0, 0, 100, 100] });
  const many = document.createElement('div');
  many.innerHTML = '<input>'.repeat(5002);
  document.body.append(many);
  atPoint = () => document.getElementById('s');
  expect((await call('pick', { x: 1, y: 1, pickId: 'g1-p1' })).screenshotAllowed).toBe(false);
});
