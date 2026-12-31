// The annotation mode's page agent (features/browser-annotate.md 계약: 페이지를 읽고 넣는 길).
//
// Main runs `agentScript(op, args)` in its own isolated world of the page: page scripts can't
// see or change it, and its state (the picks, the keyboard outline) lives in that world's
// global until the document goes. Neither the page nor the overlay supplies code: the agent is
// this fixed function, and its arguments are checked here and pass in as a JSON literal.
//
// Coordinates and sizes are the page's CSS pixels from its viewport's top left.
import type {
  AnnotateElement,
  AnnotateHoverDetail,
  AnnotateOutline,
  AnnotatePick,
  AnnotatePoint,
  AnnotateRect,
  AnnotateSides,
  AnnotateTarget,
  AnnotateTokens,
  StyleProperty,
} from './annotate-bridge.ts';

export const STYLE_PROPERTIES: readonly StyleProperty[] = [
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
];

export type AgentDirection = 'up' | 'down' | 'left' | 'right';

export interface AgentCalls {
  hover: { args: { x: number; y: number }; result: AnnotateTarget | null };
  hoverDetail: {
    args: { hoverId: string; generation: number };
    result: Omit<AnnotateHoverDetail, 'scale'> | null;
  };
  frame: {
    args: { pointer: { x: number; y: number } | null; ids: string[] };
    result: {
      hover: AnnotateOutline | null;
      boxes: Record<string, AnnotateRect | null>;
      /** The scroll area without its scrollbars: the root's client size. */
      view: { width: number; height: number };
    };
  };
  pick: {
    args: { x: number; y: number; pickId: string } | { outline: true; pickId: string };
    result: AnnotatePick | null;
  };
  walk: { args: { direction: AgentDirection }; result: AnnotateOutline | null };
  /** What the style view opens with: the pick's computed values now and the page's tokens. */
  inspect: {
    args: { pickId: string; generation?: number };
    result: { styles: Record<StyleProperty, string>; tokens: AnnotateTokens } | null;
  };
  /** The selector of a rule that matches the pick alone, or 'invalid' when the page refuses the value. */
  rule: {
    args: { pickId: string; property: StyleProperty; value: string };
    result: { selector: string } | 'invalid' | null;
  };
  /**
   * The pick's part in the page area now, whether a screenshot of it may be taken, and its rule
   * selector now (positional: it moves when the page inserts siblings before it).
   */
  shot: {
    args: { pickId: string };
    result: { bounds: AnnotateRect; safe: boolean; selector: string } | null;
  };
  release: { args: { pickId: string }; result: true };
  /** The mode ended: no outline. The picks stay for the markers of the same page. */
  reset: { args: Record<string, never>; result: true };
  /** The page moved without a new document (a route by pushState): forget every pick too. */
  clear: { args: Record<string, never>; result: true };
  /** Answers at once: tells main the page's renderer answers again. */
  probe: { args: Record<string, never>; result: true };
}

export type AgentOp = keyof AgentCalls;

/** A rule value Corral may put in a style sheet: one plain value, no way out of its declaration. */
export function styleValueAllowed(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 200 &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Refuse control characters in a value.
    !/[;{}<>\\!"'`@\u0000-\u001f\u007f]|\/\*/.test(value)
  );
}

/** What a pick's rule selector must look like when it comes back from the page. */
export const RULE_SELECTOR = /^:root(?: > :nth-child\(\d{1,6}\)){1,256}$/;

// Runs in the isolated world. Self-contained: no imports, no closures over this module.
function agent(op: string, args: Record<string, unknown>): unknown {
  type RootTokens = {
    generation: number;
    tokens: AnnotateTokens;
    unique: Map<string, string | null>;
  };
  type State = {
    picks: Map<string, Element>;
    outline: Element | null;
    hovered: Element | null;
    current: { element: Element; hoverId: string; pointer: AnnotatePoint | null } | null;
    serial: number;
    root?: RootTokens;
    paint?: OffscreenCanvasRenderingContext2D | null;
  };
  const host = window as unknown as { __corralAnnotate?: State };
  // Answers this call from now on, so later calls send only their arguments (agentCall).
  (window as unknown as { __corralAnnotateAgent?: typeof agent }).__corralAnnotateAgent = agent;
  host.__corralAnnotate ??= {
    picks: new Map(),
    outline: null,
    hovered: null,
    current: null,
    serial: 0,
  };
  const state = host.__corralAnnotate;
  const FRAMES = new Set([
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'portal',
    'fencedframe',
  ]);
  const FIELDS =
    'input:not([type="hidden" i]), textarea, select, [contenteditable]:not([contenteditable="false" i])';
  const PROTECTED = `${FIELDS}, input, script, style, noscript, template`;
  const PROPERTIES = [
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
  ];

  const rectOf = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  };
  // Only picks and sends need a crop. Chromium intersects the viewport and the element's
  // clipping ancestors, including nested scrollports, in the page's CSS pixels.
  const visiblePart = (element: Element) =>
    new Promise<AnnotateRect | null>((resolve) => {
      const observer = new IntersectionObserver(([entry]) => {
        observer.disconnect();
        const rect = entry?.intersectionRect;
        resolve(
          rect && rect.width > 0 && rect.height > 0
            ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
            : null,
        );
      });
      observer.observe(element);
    });
  const inViewport = (element: Element) => {
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
    return (
      width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight
    );
  };
  const pickable = (element: Element | null | undefined): element is Element =>
    (element instanceof HTMLElement || element instanceof SVGElement) &&
    element.isConnected &&
    element !== document.body &&
    element !== document.documentElement &&
    !FRAMES.has(element.localName.toLowerCase()) &&
    inViewport(element) &&
    getComputedStyle(element).visibility !== 'hidden';

  const visibleText = (root: Element, limit: number, nodes: number) => {
    if (root.closest(PROTECTED)) return '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node instanceof Element) {
          const style = getComputedStyle(node);
          return node.matches(PROTECTED) ||
            style.display === 'none' ||
            style.visibility === 'hidden'
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let text = '';
    let count = 0;
    for (let node = walker.nextNode(); node && text.length < limit && count++ < nodes; ) {
      text += (node.textContent ?? '').slice(0, limit - text.length);
      node = walker.nextNode();
    }
    return text;
  };
  const tidy = (value: string | null | undefined) =>
    (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  const NAMED_BY_CONTENT =
    'button, a[href], summary, h1, h2, h3, h4, h5, h6, option, legend, caption, ' +
    [
      'button',
      'link',
      'tab',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'heading',
      'checkbox',
      'radio',
      'switch',
      'option',
      'treeitem',
      'cell',
      'gridcell',
      'columnheader',
      'rowheader',
      'tooltip',
    ]
      .map((role) => `[role="${role}" i]`)
      .join(', ');
  const nameOf = (element: Element): string | null => {
    const label = tidy(element.getAttribute('aria-label'));
    if (label) return label;
    const by = element.getAttribute('aria-labelledby');
    if (by) {
      const text = tidy(
        by
          .split(/\s+/)
          .slice(0, 10)
          .map((id) => {
            const target = id ? document.getElementById(id) : null;
            return target ? visibleText(target, 200, 200) : '';
          })
          .join(' '),
      );
      if (text) return text;
    }
    if (element.matches('img, area, input[type="image" i]')) {
      const alt = tidy(element.getAttribute('alt'));
      if (alt) return alt;
    }
    const labels = (element as HTMLInputElement).labels;
    if (labels?.length) {
      const text = tidy([...labels].map((one) => visibleText(one, 200, 200)).join(' '));
      if (text) return text;
    }
    if (element.matches(NAMED_BY_CONTENT)) {
      const text = tidy(visibleText(element, 200, 200));
      if (text) return text;
    }
    return tidy(element.getAttribute('title'));
  };
  const target = (element: Element) => {
    const box = rectOf(element);
    const tag = element.localName.slice(0, 80);
    const first = element.classList[0]?.slice(0, 80);
    return {
      label: `${first ? `${tag}.${first}` : tag} ${Math.round(box.width)}×${Math.round(box.height)}`,
      name: nameOf(element),
      box,
    };
  };

  // Fields in the document and in open shadow roots; frames count, since Corral can't see in.
  // Null past the budget: too much to check, so no screenshot.
  const fieldsIn = (root: ParentNode, into: Element[] = [], budget = { left: 100000 }) => {
    for (const element of root.querySelectorAll('*')) {
      if (--budget.left < 0 || into.length > 5000) return null;
      if (element.matches(FIELDS) || FRAMES.has(element.localName.toLowerCase()))
        into.push(element);
      if (element.shadowRoot && !fieldsIn(element.shadowRoot, into, budget)) return null;
    }
    return into;
  };
  const shotSafe = (element: Element, part: AnnotateRect) => {
    if (element.closest(FIELDS)) return false;
    const fields = fieldsIn(document);
    if (!fields) return false;
    const inside = (node: Node) => element === node || element.contains(node);
    return !fields.some((field) => {
      // A field in a shadow root counts where its host is.
      let anchor: Node = field;
      while (anchor.getRootNode() instanceof ShadowRoot)
        anchor = (anchor.getRootNode() as ShadowRoot).host;
      if (inside(anchor)) return true;
      const box = field.getBoundingClientRect();
      const style = getComputedStyle(field);
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        box.width > 0 &&
        box.height > 0 &&
        box.left < part.x + part.width &&
        box.right > part.x &&
        box.top < part.y + part.height &&
        box.bottom > part.y
      );
    });
  };

  const pathOf = (element: Element) => {
    const parts: string[] = [];
    for (
      let node: Element | null = element;
      node && node !== document.body;
      node = node.parentElement
    ) {
      if (parts.length === 12) break;
      const current = node;
      const siblings = current.parentElement
        ? [...current.parentElement.children].filter(
            (other) => other.localName === current.localName,
          )
        : [current];
      parts.unshift(
        `${current.localName.toLowerCase()}:nth-of-type(${siblings.indexOf(current) + 1})`,
      );
    }
    return parts.join(' > ').slice(0, 500);
  };
  const ruleSelector = (element: Element) => {
    const parts: string[] = [];
    for (
      let node: Element | null = element;
      node && node !== document.documentElement;
      node = node.parentElement
    ) {
      const parent: Element | null = node.parentElement;
      if (!parent) return null;
      parts.unshift(`:nth-child(${[...parent.children].indexOf(node) + 1})`);
    }
    return [':root', ...parts].join(' > ');
  };
  const read = (element: Element, pickId: string, part: AnnotateRect) => {
    const computed = getComputedStyle(element);
    const styles: Record<string, string> = {};
    for (const name of PROPERTIES) styles[name] = computed.getPropertyValue(name).slice(0, 200);
    const data: AnnotateElement = {
      tag: element.localName.toLowerCase().slice(0, 80),
      role: element.getAttribute('role')?.slice(0, 120) ?? null,
      selector: pathOf(element),
      text: visibleText(element, 4000, 2000).trim(),
      bounds: part,
      styles: styles as AnnotateElement['styles'],
    };
    return {
      pickId,
      ...target(element),
      element: data,
      screenshotAllowed: shotSafe(element, part),
    };
  };
  const live = (pickId: string) => {
    const element = state.picks.get(pickId);
    return element?.isConnected ? element : null;
  };
  const pointed = (x: number, y: number) => {
    const element = document.elementFromPoint(x, y);
    return pickable(element) ? element : null;
  };
  const hover = (x: number, y: number) => {
    const element = pointed(x, y);
    if (element !== state.hovered) {
      state.hovered = element;
      state.outline = element;
    }
    return element;
  };
  const follow = (element: Element | null, pointer: AnnotatePoint | null) => {
    if (!element) {
      state.current = null;
      return null;
    }
    if (state.current?.element !== element || !!state.current.pointer !== !!pointer)
      state.current = { element, hoverId: String(++state.serial), pointer };
    else state.current.pointer = pointer;
    return { ...target(element), hoverId: state.current.hoverId };
  };
  const step = (from: Element, direction: string) => {
    const next = (node: Element) =>
      direction === 'up'
        ? node.parentElement
        : direction === 'left'
          ? node.previousElementSibling
          : node.nextElementSibling;
    if (direction === 'down') {
      for (const child of from.children) if (pickable(child)) return child;
      return null;
    }
    for (let node = next(from); node; node = next(node)) {
      if (pickable(node)) return node;
    }
    return null;
  };

  function resolvedColor(value: string): string | null {
    if (!value || value.length > 200) return null;
    const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)?.[1];
    if (hex) {
      const full = (hex.length < 5 ? hex.replace(/./g, '$&$&') : hex).toLowerCase();
      if (full.length === 8 && full.endsWith('00')) return null;
      return `#${full.length === 8 && full.endsWith('ff') ? full.slice(0, 6) : full}`;
    }
    const rgb =
      /^rgba?\(\s*(\d{1,3})[,\s]+(\d{1,3})[,\s]+(\d{1,3})(?:[,/\s]+([\d.]+))?\s*\)$/i.exec(value);
    const byte = (n: number) => n.toString(16).padStart(2, '0');
    if (rgb) {
      const channels = rgb.slice(1, 4).map(Number);
      const alpha = Math.round(Number(rgb[4] ?? 1) * 255);
      if (channels.some((n) => n > 255) || !(alpha > 0 && alpha <= 255)) return null;
      return `#${channels.map(byte).join('')}${alpha < 255 ? byte(alpha) : ''}`;
    }
    if (
      typeof OffscreenCanvas === 'undefined' ||
      !/^(?:[a-z]+|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([a-z\d.,%+/\s-]+\))$/i.test(
        value,
      ) ||
      /^(?:transparent|currentcolor|inherit|initial|unset|revert)$/i.test(value) ||
      !CSS.supports('color', value)
    )
      return null;
    if (state.paint === undefined)
      state.paint = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    const paint = state.paint;
    if (!paint) return null;
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = 'transparent';
    paint.fillStyle = value;
    paint.fillRect(0, 0, 1, 1);
    const pixel = paint.getImageData(0, 0, 1, 1).data;
    if (!pixel[3]) return null;
    return `#${Array.from(pixel.slice(0, pixel[3] === 255 ? 3 : 4), byte).join('')}`;
  }

  function rootTokens(): RootTokens {
    const generation = args.generation as number;
    if (state.root?.generation === generation) return state.root;
    const names = new Set<string>();
    let budget = 20000;
    let declarations = 20000;
    const visit = (rules: CSSRuleList | undefined) => {
      if (!rules) return;
      for (const rule of rules) {
        if (budget-- <= 0 || declarations <= 0) return;
        const style = (rule as CSSStyleRule).style;
        const selector = (rule as CSSStyleRule).selectorText;
        if (
          style &&
          typeof selector === 'string' &&
          selector.split(',').some((one) => one.trim() === ':root')
        )
          for (let i = 0; i < style.length; i++) {
            if (declarations-- <= 0) return;
            const name = style.item(i);
            if (name.startsWith('--') && name.length <= 100) names.add(name);
          }
        visit((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheets of [document.styleSheets, document.adoptedStyleSheets ?? []]) {
      for (const sheet of sheets) {
        if (budget <= 0 || declarations <= 0) break;
        try {
          visit(sheet.cssRules);
        } catch {}
      }
    }
    const root = getComputedStyle(document.documentElement);
    const rem = Number.parseFloat(root.getPropertyValue('font-size'));
    const tokens: AnnotateTokens = { colors: [], lengths: [] };
    const unique = new Map<string, string | null>();
    for (const name of [...names].sort()) {
      const value = root.getPropertyValue(name).trim();
      if (!value || value.length > 200) continue;
      let key: string | null = null;
      if (CSS.supports('color', value)) {
        tokens.colors.push({ name, value });
        key = resolvedColor(value);
      } else if (!/^[a-z-]+$/i.test(value) && CSS.supports('width', value)) {
        tokens.lengths.push({ name, value });
        const length = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem)$/i.exec(value);
        if (length) {
          const px = Number(length[1]) * (length[2]?.toLowerCase() === 'rem' ? rem : 1);
          if (Math.abs(px) <= 100000 && px !== 0) key = `${px}px`;
        }
      }
      if (key) unique.set(key, !unique.has(key) && /^--[\w-]{1,98}$/.test(name) ? name : null);
      if (tokens.colors.length + tokens.lengths.length >= 1000) {
        unique.clear();
        break;
      }
    }
    if (budget <= 0 || declarations <= 0) unique.clear();
    state.root = { generation, tokens, unique };
    return state.root;
  }

  function hoverDetail(element: Element): AgentCalls['hoverDetail']['result'] {
    const style = getComputedStyle(element);
    let valid = true;
    const number = (raw: string, negative = false) => {
      const n = raw.length > 200 ? Number.NaN : Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) > 100000 || (!negative && n < 0)) valid = false;
      return n;
    };
    const sides = (kind: 'margin' | 'border' | 'padding') =>
      ['top', 'right', 'bottom', 'left'].map((side) => {
        const value = style.getPropertyValue(`${kind}-${side}${kind === 'border' ? '-width' : ''}`);
        return number(value.replace(/px$/, ''), kind === 'margin');
      }) as AnnotateSides;
    const margin = sides('margin');
    const border = sides('border');
    const padding = sides('padding');
    const px = (value: string) => (value?.endsWith('px') ? number(value.slice(0, -2)) : null);
    const fontSize = px(style.fontSize);
    const lineHeight = px(style.lineHeight);
    const fontWeight =
      style.fontWeight && style.fontWeight !== 'normal' ? number(style.fontWeight) : null;
    let radius: AnnotateSides | null = null;
    const corners = style.borderRadius;
    if (
      corners &&
      corners.length <= 200 &&
      /^\d+(?:\.\d+)?px(?: \d+(?:\.\d+)?px){0,3}$/.test(corners)
    ) {
      const [a = 0, b = a, c = a, d = b] = corners
        .split(' ')
        .map((value) => number(value.slice(0, -2)));
      radius = [a, b, c, d];
    }
    if (!valid) return null;
    let bands = !margin.some((v) => v < 0) && element.getClientRects().length <= 1;
    let depth = 0;
    for (let node: Element | null = element; node && bands; node = node.parentElement) {
      const computed = node === element ? style : getComputedStyle(node);
      bands =
        ++depth <= 256 &&
        ![
          computed.transform,
          computed.translate,
          computed.rotate,
          computed.scale,
          computed.perspective,
        ].some((value) => value && value !== 'none');
    }
    const color = resolvedColor(style.color);
    const background = resolvedColor(style.backgroundColor);
    const { unique } = rootTokens();
    const tokens: Record<string, string> = {};
    const match = (key: string | null) => {
      if (!key) return;
      const name = unique.get(key);
      if (name) tokens[key] = name;
    };
    match(color);
    match(background);
    for (const length of [
      ...margin,
      ...padding,
      ...border,
      ...(radius ?? []),
      fontSize,
      lineHeight,
    ])
      if (length) match(`${length}px`);
    return {
      bands,
      margin,
      border,
      padding,
      radius,
      fontSize,
      lineHeight,
      fontWeight,
      color: color === '#000000' && !tokens[color] && !background ? null : color,
      background,
      tokens,
    };
  }

  switch (op) {
    case 'hover': {
      const element = hover(args.x as number, args.y as number);
      return element ? target(element) : null;
    }
    case 'hoverDetail': {
      const current = state.current;
      if (!current || current.hoverId !== args.hoverId) return null;
      const { element, pointer } = current;
      if (
        !pickable(element) ||
        (pointer ? document.elementFromPoint(pointer.x, pointer.y) : state.outline) !== element
      )
        return null;
      return hoverDetail(element);
    }
    case 'frame': {
      const pointer = args.pointer as { x: number; y: number } | null;
      const boxes: Record<string, AnnotateRect | null> = {};
      for (const id of args.ids as string[]) {
        const element = live(id);
        const box = element ? rectOf(element) : null;
        boxes[id] = box && (box.width > 0 || box.height > 0) ? box : null;
      }
      const root = document.documentElement;
      return {
        hover: pointer ? follow(hover(pointer.x, pointer.y), pointer) : null,
        boxes,
        view: {
          width: Math.min(innerWidth, root.clientWidth || innerWidth),
          height: Math.min(innerHeight, root.clientHeight || innerHeight),
        },
      };
    }
    case 'pick': {
      const element = args.outline
        ? pickable(state.outline)
          ? state.outline
          : null
        : pointed(args.x as number, args.y as number);
      if (!element) return null;
      const pickId = args.pickId as string;
      return visiblePart(element).then((part) => {
        if (!part) return null;
        state.picks.set(pickId, element);
        state.outline = element;
        return read(element, pickId, part);
      });
    }
    case 'walk': {
      if (!pickable(state.outline)) {
        state.outline = pointed(innerWidth / 2, innerHeight / 2);
        return follow(state.outline, null);
      }
      const next = step(state.outline, args.direction as string);
      if (!next) return null;
      state.outline = next;
      return follow(next, null);
    }
    case 'inspect': {
      const picked = live(args.pickId as string);
      if (!picked) return null;
      const computed = getComputedStyle(picked);
      const styles: Record<string, string> = {};
      for (const name of PROPERTIES) styles[name] = computed.getPropertyValue(name).slice(0, 200);
      return { styles, tokens: rootTokens().tokens };
    }
    case 'rule': {
      const element = live(args.pickId as string);
      if (!element) return null;
      if (!CSS.supports(args.property as string, args.value as string)) return 'invalid';
      const selector = ruleSelector(element);
      return selector ? { selector } : null;
    }
    case 'shot': {
      const element = live(args.pickId as string);
      if (!element) return null;
      return visiblePart(element).then((part) => {
        const selector = part && ruleSelector(element);
        return part && selector ? { bounds: part, safe: shotSafe(element, part), selector } : null;
      });
    }
    case 'release':
      state.picks.delete(args.pickId as string);
      return true;
    case 'reset':
      state.current = null;
      state.outline = null;
      state.hovered = null;
      return true;
    case 'clear':
      state.picks.clear();
      state.current = null;
      state.root = undefined;
      state.outline = null;
      state.hovered = null;
      return true;
    case 'probe':
      return true;
    default:
      return null;
  }
}

const PICK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const point = (value: unknown) => {
  const { x, y } = (value ?? {}) as { x?: unknown; y?: unknown };
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y))
    throw new Error('Invalid annotate point');
  return { x, y };
};
const pickId = (value: unknown) => {
  if (typeof value !== 'string' || !PICK_ID.test(value)) throw new Error('Invalid pick id');
  return value;
};

/** What `agentCall` answers when this document's world has no agent yet: send `agentScript`. */
export const AGENT_MISSING = '__corral_annotate_agent_missing__';

/**
 * The short script for one call to an agent already in this document's world; it answers
 * AGENT_MISSING when there is none (a new document). Same checks as agentScript.
 */
export function agentCall<Op extends AgentOp>(op: Op, args: AgentCalls[Op]['args']): string {
  const call = JSON.stringify([op, cleanArgs(op, args)]).slice(1, -1);
  return `typeof __corralAnnotateAgent==='function'?__corralAnnotateAgent(${call}):${JSON.stringify(AGENT_MISSING)}`;
}

/** The fixed script for one agent call; throws on an operation or argument it doesn't take. */
export function agentScript<Op extends AgentOp>(op: Op, args: AgentCalls[Op]['args']): string {
  return `(${agent.toString()})(${JSON.stringify(op)},${JSON.stringify(cleanArgs(op, args))})`;
}

function cleanArgs<Op extends AgentOp>(op: Op, args: AgentCalls[Op]['args']) {
  const input = args as Record<string, unknown>;
  let clean: Record<string, unknown>;
  switch (op as AgentOp) {
    case 'hoverDetail':
    case 'inspect': {
      const generation = op === 'inspect' && input.generation === undefined ? 0 : input.generation;
      if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0)
        throw new Error('Invalid annotation generation');
      clean =
        op === 'inspect'
          ? { pickId: pickId(input.pickId), generation }
          : { hoverId: pickId(input.hoverId), generation };
      break;
    }
    case 'hover':
      clean = point(input);
      break;
    case 'frame': {
      const ids = input.ids;
      if (!Array.isArray(ids) || ids.length > 200) throw new Error('Invalid tracked picks');
      clean = {
        pointer: input.pointer === null ? null : point(input.pointer),
        ids: ids.map(pickId),
      };
      break;
    }
    case 'pick':
      clean =
        input.outline === true
          ? { outline: true, pickId: pickId(input.pickId) }
          : { ...point(input), pickId: pickId(input.pickId) };
      break;
    case 'walk':
      if (!['up', 'down', 'left', 'right'].includes(input.direction as string))
        throw new Error('Invalid walk direction');
      clean = { direction: input.direction };
      break;
    case 'rule':
      if (!STYLE_PROPERTIES.includes(input.property as StyleProperty))
        throw new Error('Invalid style property');
      if (!styleValueAllowed(input.value)) throw new Error('Invalid style value');
      clean = { pickId: pickId(input.pickId), property: input.property, value: input.value };
      break;
    case 'shot':
    case 'release':
      clean = { pickId: pickId(input.pickId) };
      break;
    case 'reset':
    case 'clear':
    case 'probe':
      clean = {};
      break;
    default:
      throw new Error('Unknown annotate operation');
  }
  return clean;
}
