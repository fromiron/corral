// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { conversationFinder } from './conversationFind.ts';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('marks consecutive text nodes, follows a streaming reply, and reveals an already loaded offscreen request', async () => {
  const timeline = document.createElement('div');
  document.body.append(timeline);
  timeline.innerHTML =
    '<div data-chat-item="a"><div data-reply-body><p>one <strong>match</strong> here</p><button>one match</button></div><details open data-testid="chat-result"><p class="corral-markdown">one match in a check report</p></details></div>';
  const highlights = new Map<string, Set<Range>>();
  vi.stubGlobal('CSS', { highlights });
  vi.stubGlobal(
    'Highlight',
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  const changed = vi.fn(),
    placed = vi.fn();
  window.addEventListener('corral:chat-place', placed);
  const finder = conversationFinder(
    timeline,
    'session',
    () => [
      { id: 'a', replies: [] },
      { id: 'b', request: 'one match outside the window', replies: [] },
    ],
    changed,
  );
  try {
    finder.find('one match');
    expect(changed).toHaveBeenLastCalledWith(1, 2);
    expect(
      [...(highlights.get('corral-conversation-find-current') ?? [])].map((r) => r.toString()),
    ).toEqual(['one match']);
    finder.step(1);
    expect(placed.mock.calls[0]?.[0]).toMatchObject({ detail: { id: 'b' } });
    timeline.insertAdjacentHTML(
      'beforeend',
      '<div data-chat-item="b"><article><div><p class="whitespace-pre-wrap">one match outside the window</p></div></article></div>',
    );
    await vi.waitFor(() =>
      expect(highlights.get('corral-conversation-find-current')?.size).toBe(1),
    );
    timeline.querySelector('[data-reply-body] p')?.append(' one match');
    await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(3, 3));
    finder.step(1);
    expect(changed).toHaveBeenLastCalledWith(1, 3);
  } finally {
    finder.dispose();
    window.removeEventListener('corral:chat-place', placed);
  }
  expect(highlights.size).toBe(0);
});

it('keeps the timeline clear of the find bar and scrolls a match out from under it', () => {
  const host = document.createElement('div');
  const timeline = document.createElement('div');
  const bar = document.createElement('search');
  host.append(timeline, bar);
  document.body.append(host);
  timeline.innerHTML =
    '<div data-chat-item="a"><article><div><p class="whitespace-pre-wrap">notes</p></div></article></div>';
  const box = (top: number, bottom: number) => ({ top, bottom }) as DOMRect;
  timeline.getBoundingClientRect = () => box(0, 600);
  bar.getBoundingClientRect = () => box(8, 48);
  Object.defineProperty(timeline, 'clientHeight', { value: 600 });
  let scrolled = 300;
  Object.defineProperty(timeline, 'scrollTop', {
    get: () => scrolled,
    set: (value: number) => {
      scrolled = value;
    },
  });
  vi.stubGlobal('CSS', { highlights: new Map() });
  vi.stubGlobal(
    'Highlight',
    class extends Set<Range> {
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    },
  );
  const original = Range.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => box(20, 36);
  const finder = conversationFinder(
    timeline,
    'session',
    () => [{ id: 'a', request: 'notes', replies: [] }],
    vi.fn(),
    bar,
  );
  try {
    expect(timeline.style.paddingTop).toBe('56px');
    expect(timeline.style.scrollPaddingTop).toBe('56px');
    finder.find('notes');
    expect(scrolled).toBeLessThan(300);
  } finally {
    finder.dispose();
    Range.prototype.getBoundingClientRect = original;
  }
  expect(timeline.style.paddingTop).toBe('');
  expect(timeline.style.scrollPaddingTop).toBe('');
});
