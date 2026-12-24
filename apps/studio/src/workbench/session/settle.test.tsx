// @vitest-environment jsdom
import { Activity, act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRequestHold } from './settle.ts';

function Probe({ request }: { request: string | null }) {
  const held = useRequestHold(request);
  return <output>{held ? 'held' : 'free'}</output>;
}

// Frames run by hand: a frame is what paints, and each runs the callbacks waiting for it. A
// cancelled callback is taken out, as the browser does.
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let strict = false;
let root: Root;
let container: HTMLElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames = new Map();
  strict = false;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextFrame += 1;
    frames.set(nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Under StrictMode, as the app runs in development: effects are cleaned up and run again on mount.
const show = (request: string | null) =>
  act(() =>
    root.render(
      strict ? (
        <StrictMode>
          <Probe request={request} />
        </StrictMode>
      ) : (
        <Probe request={request} />
      ),
    ),
  );
const paint = () =>
  act(() => {
    const waiting = [...frames.values()];
    frames = new Map();
    for (const callback of waiting) callback(performance.now());
  });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const held = () => container.textContent === 'held';

/** One request painted, then another in its place: held from here. */
function heldAfterAnother() {
  show('a');
  paint();
  show('b');
  expect(held()).toBe(true);
}

it('takes the first request at once', () => {
  show('a');
  paint();
  expect(held()).toBe(false);
});

it('counts the wait from the frame that paints the next request, however late it is', () => {
  heldAfterAnother();
  // No frame yet: its buttons are not on screen, and the clock has not started.
  wait(1000);
  expect(held()).toBe(true);
  paint();
  wait(599);
  expect(held()).toBe(true);
  wait(1);
  expect(held()).toBe(false);
});

it('counts again from each return of a request that left while held', () => {
  heldAfterAnother();
  paint();
  for (let round = 0; round < 2; round += 1) {
    wait(200);
    show(null);
    paint();
    show('b');
    expect(held()).toBe(true);
    paint();
  }
  // 400 ms after the first came, 0 after the last return: the whole wait again.
  wait(599);
  expect(held()).toBe(true);
  wait(1);
  expect(held()).toBe(false);
});

it('waits for one frame at a time, however often it renders before the frame', () => {
  heldAfterAnother();
  for (let render = 0; render < 10; render += 1) show('b');
  expect(frames.size).toBe(1);
});

it('under StrictMode, lets another approval go a frame and the wait after it comes', async () => {
  strict = true;
  show('a');
  paint();
  show('b');
  expect(held()).toBe(true);
  paint();
  wait(599);
  expect(held()).toBe(true);
  wait(1);
  expect(held()).toBe(false);
});

it('holds the original approval again when it takes the place of the second', () => {
  show('a');
  paint();
  show('b');
  paint();
  wait(600);
  expect(held()).toBe(false);
  show('a');
  expect(held()).toBe(true);
  paint();
  wait(599);
  expect(held()).toBe(true);
  wait(1);
  expect(held()).toBe(false);
});

it('counts a wait that was counting again from the frame that paints it shown again', async () => {
  const place = (request: string | null, visible: boolean) =>
    act(() =>
      root.render(
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <Probe request={request} />
        </Activity>,
      ),
    );
  const next = 'b';
  place('a', true);
  paint();
  place(next, true);
  paint();
  wait(300);
  // Hidden while it counts: its effects are cleaned up, and nothing of it is on screen.
  place(next, false);
  paint();
  wait(1000);
  // Shown again: held, and the whole wait counts from the frame that paints it.
  place(next, true);
  expect(held()).toBe(true);
  wait(1000);
  expect(held()).toBe(true);
  paint();
  wait(599);
  expect(held()).toBe(true);
  wait(1);
  expect(held()).toBe(false);
});
