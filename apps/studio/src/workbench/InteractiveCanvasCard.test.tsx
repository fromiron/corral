// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { InteractiveCanvasCard } from './InteractiveCanvasCard.tsx';

// docs/specs/features/interactive-canvas.md, chat-widgets-contract.md CANVAS-01/02.

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));

const ID = '0b6f3a8e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const HTML = '<p>Counter</p><script>document.title = "ran"</script>';
const t = messages.InteractiveCanvas;

let container: HTMLDivElement;
let root: Root;
let register: ReturnType<typeof vi.fn>;
let release: ReturnType<typeof vi.fn>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  register = vi.fn(async () => ({
    kind: 'interactive_canvas',
    id: ID,
    bytes: HTML.length,
    provenance: 'generated_preview',
    inertFallback: true,
  }));
  release = vi.fn(async () => undefined);
  fixture.services = {
    mode: 'server',
    workspaces: { registerInteractiveCanvas: register, releaseInteractiveCanvas: release },
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function show(
  desktop: { openInteractiveCanvas?(id: string): Promise<{ inertFallback: boolean }> } | null,
  locale: 'en' | 'ko' = 'en',
) {
  await act(async () =>
    root.render(
      <IntlProvider locale={locale} messages={locale === 'en' ? messages : ko} timeZone="UTC">
        <InteractiveCanvasCard html={HTML} desktop={desktop} />
      </IntlProvider>,
    ),
  );
}

const button = (name: string) =>
  [...container.querySelectorAll('button')].find((each) => each.textContent?.includes(name));

async function click(name: string) {
  const target = button(name);
  if (!target) throw new Error(`no button ${name}`);
  await act(async () => target.click());
}

const executedNothing = () => {
  expect(container.querySelector('iframe, script, object, embed')).toBeNull();
  expect(container.innerHTML).not.toContain('srcdoc');
  expect(document.title).not.toBe('ran');
};

describe('InteractiveCanvasCard', () => {
  it('always carries the not-evidence header, in the reader’s language', async () => {
    await show(null, 'ko');
    expect(container.textContent).toContain('모델 생성 인터랙티브 미리보기 (실행 증빙 아님)');
    expect(container.textContent).toContain(ko.InteractiveCanvas.badge);
  });

  it('opens the isolated viewer only on request in a desktop that confirms it, and releases on close', async () => {
    const openInteractiveCanvas = vi.fn(async () => ({ inertFallback: false }));
    await show({ openInteractiveCanvas });
    expect(container.textContent).toContain(t.banner);
    expect(register).not.toHaveBeenCalled();
    await click(t.open);
    expect(register).toHaveBeenCalledWith({ html: HTML });
    expect(openInteractiveCanvas).toHaveBeenCalledWith(ID);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(t.opened);
    expect(release).not.toHaveBeenCalled();
    await click(t.close);
    expect(release).toHaveBeenCalledWith(ID);
    expect(button(t.open)).toBeTruthy();
    executedNothing();
  });

  it('releases a registered canvas when the card goes away while it is open', async () => {
    await show({ openInteractiveCanvas: async () => ({ inertFallback: false }) });
    await click(t.open);
    await act(async () => root.render(<div />));
    expect(release).toHaveBeenCalledWith(ID);
  });

  it('falls back inert and releases at once when the desktop cannot isolate it', async () => {
    await show({ openInteractiveCanvas: async () => ({ inertFallback: true }) });
    await click(t.open);
    expect(release).toHaveBeenCalledWith(ID);
    expect(container.textContent).toContain(t.inertTitle);
    expect(container.textContent).toContain(t.refused);
    expect(button(t.open)).toBeUndefined();
    executedNothing();
  });

  it('in browser Studio shows the inert notice and the source as text, never registering', async () => {
    await show(null);
    expect(container.textContent).toContain(t.banner);
    expect(container.textContent).toContain(t.inertTitle);
    expect(container.textContent).toContain(t.desktopOnly);
    expect(button(t.open)).toBeUndefined();
    const source = container.querySelector('details');
    expect(source?.querySelector('summary')?.textContent).toBe(t.source);
    expect(source?.querySelector('pre')?.textContent).toBe(HTML);
    expect(register).not.toHaveBeenCalled();
    executedNothing();
  });

  it('says so when the host refuses to register the canvas', async () => {
    register.mockRejectedValueOnce(new Error('Canvas capacity reached'));
    const openInteractiveCanvas = vi.fn(async () => ({ inertFallback: false }));
    await show({ openInteractiveCanvas });
    await click(t.open);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(t.failed);
    expect(openInteractiveCanvas).not.toHaveBeenCalled();
    expect(button(t.open)).toBeTruthy();
  });
});
