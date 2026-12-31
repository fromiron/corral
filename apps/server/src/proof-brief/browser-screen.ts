/// <reference lib="dom" />
import { setTimeout as delay } from 'node:timers/promises';
import type { ScreenAction, ScreenProposal } from '@corral/contracts';
import type { CDPSession } from 'playwright';
import type { ScreenObservation, Stability } from './browser.ts';
import { bounded } from './stability.ts';

type Send = CDPSession['send'];
type Failure = NonNullable<ScreenObservation['failure']>;
type Key = Extract<ScreenAction, { kind: 'press' }>['key'];
const keyCodes: Record<Key, number> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Space: 32,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

export function sameScreenPath(actual: string, target: string) {
  const path = (url: string) => new URL(url).pathname.replace(/\/$/, '');
  return path(actual) === path(target);
}

export class ScreenSession {
  interacting = false;
  navigationFailed = false;
  private blockedWriteRequests = 0;

  blockWrite(method: string) {
    if (!this.interacting || method === 'GET' || method === 'HEAD') return false;
    this.blockedWriteRequests++;
    return true;
  }

  observation(failure?: Failure): ScreenObservation {
    if (this.navigationFailed) failure = 'navigation';
    return {
      ...(failure ? { failure } : {}),
      ...(this.blockedWriteRequests ? { blockedWriteRequests: this.blockedWriteRequests } : {}),
    };
  }
}

export async function finishProofAnimations() {
  const roots: (Document | ShadowRoot)[] = [document];
  const animations: Animation[] = [];
  for (const root of roots) {
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    });
    for (const animation of root.getAnimations())
      if (animation.playState !== 'finished') animations.push(animation);
  }
  if (!animations.length) return;
  await Promise.allSettled(animations.map((animation) => animation.ready));
  for (const animation of animations) {
    if (animation.playState === 'idle' || animation.playState === 'finished') continue;
    if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) {
      if (!animation.playbackRate) animation.playbackRate = 1;
      animation.finish();
    } else animation.cancel();
  }
  await new Promise<number>(requestAnimationFrame);
}

function visibleText(text: string) {
  const normalize = (value: string) =>
    value
      .replace(/[\u200b\u00ad]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const expected = normalize(text);
  if (!expected || !document.body) return 'missing';
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const visible: string[] = [];
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!node.parentElement?.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      continue;
    range.selectNodeContents(node);
    const { width, height } = range.getBoundingClientRect();
    if (width > 0 && height > 0) visible.push(node.nodeValue ?? '');
  }
  return normalize(visible.join(' ')).includes(expected) ? 'ok' : 'missing';
}

type Step = Failure | 'ok' | { x: number; y: number };

function inspectTarget(this: HTMLElement, action?: ScreenAction): Step {
  const box = this.getBoundingClientRect();
  if (
    !this.isConnected ||
    !box.width ||
    !box.height ||
    !this.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  )
    return 'missing';
  if (!action) return 'ok';
  if (this.matches('input:is([type=password i],[type=file i])')) return 'unsafe';
  if (this.closest('[inert], [aria-disabled=true]') || this.matches(':disabled')) return 'action';
  this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (action.kind === 'click' || action.kind === 'hover') {
    const { x, y, width, height } = this.getBoundingClientRect();
    const point = { x: x + width / 2, y: y + height / 2 };
    const root = this.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(point.x, point.y);
    if (!hit || !this.contains(hit)) return 'action';
    if (hit.closest('input:is([type=password i],[type=file i])')) return 'unsafe';
    return point;
  }
  if (action.kind === 'select') {
    if (!(this instanceof HTMLSelectElement)) return 'action';
    const options = Array.from(this.options).filter((option) => option.label === action.value);
    if (options.length > 1) return 'ambiguous';
    if (!options[0] || options[0].matches(':disabled, [hidden]')) return 'action';
    this.selectedIndex = options[0].index;
  } else {
    this.focus();
    if (!this.matches(':focus')) return 'action';
    if (this.matches('input:is([type=password i],[type=file i])')) return 'unsafe';
    if (action.kind === 'press') return 'ok';
    if (
      action.kind !== 'fill' ||
      !(
        this instanceof HTMLTextAreaElement ||
        (this instanceof HTMLInputElement &&
          ['text', 'email', 'number', 'search', 'tel', 'url'].includes(this.type))
      ) ||
      this.readOnly
    )
      return 'action';
    this.value = action.value;
    if (this.value !== action.value) return 'action';
  }
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok';
}

export async function prepareProofFrame(send: Send) {
  const { frameTree } = await send('Page.getFrameTree');
  const { executionContextId } = await send('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id,
    worldName: 'corral-proof-screen',
  });
  const { exceptionDetails } = await send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: finishProofAnimations.toString(),
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error();
  return executionContextId;
}

async function locate(
  send: Send,
  target: ScreenAction | NonNullable<ScreenProposal['ready']>,
): Promise<Step> {
  const executionContextId = await prepareProofFrame(send);
  if ('text' in target) {
    const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
      executionContextId,
      functionDeclaration: visibleText.toString(),
      arguments: [{ value: target.text }],
      returnByValue: true,
    });
    if (exceptionDetails || !['ok', 'missing'].includes(result.value)) throw new Error();
    return result.value;
  }
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const { nodes } = await send('Accessibility.queryAXTree', {
    nodeId: root.nodeId,
    accessibleName: target.name,
    role: target.role,
  });
  const inspect = async (objectId: string, step?: ScreenAction): Promise<Step> => {
    const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: inspectTarget.toString(),
      arguments: step ? [{ value: step }] : [],
      returnByValue: true,
    });
    if (exceptionDetails || !result.value) throw new Error();
    return result.value;
  };
  let match: string | undefined;
  for (const node of nodes) {
    if (node.ignored || node.name?.value !== target.name || node.role?.value !== target.role)
      continue;
    const { object } = await send('DOM.resolveNode', {
      backendNodeId: node.backendDOMNodeId,
      executionContextId,
      objectGroup: 'proof-screen',
    });
    if (!object.objectId) throw new Error();
    if ((await inspect(object.objectId)) !== 'ok') continue;
    if (match) return 'ambiguous';
    match = object.objectId;
  }
  if (!match) return 'missing';
  return 'kind' in target ? inspect(match, target) : 'ok';
}

async function interact(send: Send, action: ScreenAction): Promise<Failure | undefined> {
  const result = await locate(send, action);
  if (typeof result === 'object') {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...result });
    if (action.kind === 'click') {
      const button = { ...result, button: 'left', clickCount: 1 } as const;
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...button });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button });
    }
  } else if (result !== 'ok') return result;
  else if (action.kind === 'press') {
    if (!Object.hasOwn(keyCodes, action.key)) return 'unsafe';
    const key = {
      key: action.key === 'Space' ? ' ' : action.key,
      code: action.key,
      windowsVirtualKeyCode: keyCodes[action.key],
    };
    const text = action.key === 'Enter' ? '\r' : action.key === 'Space' ? ' ' : undefined;
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
}

export async function runScreen<T extends { stability: Stability }>(
  session: ScreenSession,
  screen: ScreenProposal,
  send: Send,
  settle: () => Promise<T>,
  { timeoutMs, previous, signal }: { timeoutMs: number; previous?: boolean; signal?: AbortSignal },
): Promise<{ frame?: T; observation: ScreenObservation }> {
  let stage: Failure = 'ready';
  const stopped = (reason: Failure) => ({ observation: session.observation(reason) });
  try {
    let frame = await settle();
    if (frame.stability !== 'stable' || session.navigationFailed) return stopped('unstable');
    for (const action of screen.actions ?? []) {
      signal?.throwIfAborted();
      session.interacting = true;
      stage = 'action';
      const failure = await bounded(interact(send, action), timeoutMs, signal);
      if (session.navigationFailed) return stopped('navigation');
      if (failure === 'missing') return { frame, observation: session.observation(failure) };
      if (failure) return stopped(failure);
      stage = 'ready';
      frame = await settle();
      if (frame.stability !== 'stable' || session.navigationFailed) return stopped('unstable');
    }
    if (screen.ready) {
      const waitMs = previous ? 3000 : timeoutMs;
      const pollMs = 50;
      const deadline = performance.now() + waitMs;
      for (;;) {
        signal?.throwIfAborted();
        if (session.navigationFailed) return stopped('navigation');
        const remaining = deadline - performance.now();
        if (previous && remaining <= pollMs) {
          if (remaining > 0) await delay(remaining, undefined, { signal });
          break;
        }
        if (remaining <= 0) return stopped('ready');
        const match = await bounded(locate(send, screen.ready), remaining, signal);
        if (match === 'ambiguous') return stopped(match);
        if (match === 'ok') break;
        if (match !== 'missing') return stopped('ready');
        await delay(pollMs, undefined, { signal });
      }
      frame = await settle();
      if (frame.stability !== 'stable' || session.navigationFailed) return stopped('unstable');
      const match = await bounded(locate(send, screen.ready), waitMs, signal);
      if (session.navigationFailed) return stopped('navigation');
      if (previous && match === 'missing')
        return { frame, observation: { ...session.observation(), readyOnlyAfter: true } };
      if (match !== 'ok') return stopped(match === 'ambiguous' ? match : 'ready');
    }
    return { frame, observation: session.observation() };
  } catch {
    signal?.throwIfAborted();
    return stopped(stage);
  }
}
