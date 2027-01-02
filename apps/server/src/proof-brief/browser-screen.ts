/// <reference lib="dom" />
import { setTimeout as delay } from 'node:timers/promises';
import type { ScreenAction, ScreenProposal } from '@corral/contracts';
import { redactCredentials } from '@corral/core/redact';
import type { CDPSession } from 'playwright';
import type { ScreenObservation, Stability } from './browser.ts';
import type { GuideDecision, GuideView, ScreenGuide } from './screen-guide.ts';
import { bounded, LONG_WAIT_MS } from './stability.ts';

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

export function canGuide(
  screens: ScreenProposal[] | undefined,
  indices: number[] | undefined,
  variants: number,
  previous?: boolean,
) {
  const screen = screens?.[0];
  const index = indices?.[0] ?? -1;
  return (
    !previous &&
    screens?.length === 1 &&
    !!screen &&
    !screen.ready &&
    !screen.actions?.length &&
    indices?.length === 1 &&
    Number.isSafeInteger(index) &&
    index >= 0 &&
    index < variants
  );
}

export class ScreenSession {
  interacting = false;
  navigationFailed = false;
  readonly guarded: boolean;
  private blockedWriteRequests = 0;

  constructor(guarded = false) {
    this.guarded = guarded;
  }

  blockWrite(method: string) {
    if ((!this.guarded && !this.interacting) || method === 'GET' || method === 'HEAD') return false;
    this.blockedWriteRequests++;
    return true;
  }

  get failure(): Failure | undefined {
    if (this.navigationFailed) return 'navigation';
    return this.guarded && this.blockedWriteRequests ? 'unsafe' : undefined;
  }

  observation(failure?: Failure): ScreenObservation {
    failure = this.failure ?? failure;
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

function visibleText(text?: string) {
  const normalize = (value: string) =>
    value
      .replace(/[\u200b\u00ad]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const expected = text === undefined ? undefined : normalize(text);
  if (!document.body || expected === '') return text === undefined ? '' : 'missing';
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const visible: string[] = [];
  let length = 0;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!node.parentElement?.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
      continue;
    if (text === undefined && node.parentElement.closest('input,textarea,[contenteditable]'))
      continue;
    range.selectNodeContents(node);
    const { width, height } = range.getBoundingClientRect();
    if (width <= 0 || height <= 0) continue;
    const part = node.nodeValue ?? '';
    visible.push(part);
    length += part.length;
    if (text === undefined && length >= 4096) break;
  }
  const value = normalize(visible.join(' '));
  if (expected === undefined) return value.slice(0, 4096);
  return value.includes(expected) ? 'ok' : 'missing';
}

type Step = Failure | 'ok' | { x: number; y: number; width?: number; height?: number };

type Inspection = ScreenAction | 'ready' | 'fields' | 'frame' | 'bounds';

function inspectTarget(this: HTMLElement, action?: Inspection, guarded = false): Step {
  const editable = (node: Element): node is HTMLInputElement | HTMLTextAreaElement =>
    node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement &&
      ['text', 'email', 'number', 'search', 'tel', 'url'].includes(node.type));
  const unsafe = (node: Element) => {
    const field = node.closest('input,textarea') ?? node.closest('label')?.control;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return false;
    if (field.type === 'password' || field.type === 'file') return true;
    if (!guarded) return false;
    const hint = ['name', 'id', 'autocomplete', 'aria-label', 'placeholder']
      .map((key) => field.getAttribute(key))
      .concat(Array.from(field.labels ?? [], (label) => label.textContent))
      .concat(Array.from(field.ariaLabelledByElements ?? [], (label) => label.textContent))
      .join(' ');
    return /password|passcode|one-time-code|cc-|secret|(?:api|private)[\s_-]?key|token/i.test(hint);
  };
  const visible = (node: Element) => {
    const box = node.getBoundingClientRect();
    return (
      node.isConnected &&
      box.width &&
      box.height &&
      node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    );
  };
  if (action === 'fields') {
    const roots: (Document | ShadowRoot)[] = [document];
    for (const root of roots) {
      for (const node of root.querySelectorAll('*')) {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        if (
          (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
          node.value &&
          visible(node) &&
          unsafe(node)
        )
          return 'unsafe';
      }
    }
    return 'ok';
  }
  if (!(this instanceof Element) || !visible(this)) return 'missing';
  if (!action) return 'ok';
  if (unsafe(this)) return 'unsafe';
  if (action === 'ready') return 'ok';
  if (action === 'frame' || action === 'bounds') {
    if (action === 'frame')
      this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const box = this.getBoundingClientRect();
    const x = Math.max(0, Math.floor(box.left)),
      y = Math.max(0, Math.floor(box.top));
    const width = Math.min(innerWidth, Math.ceil(box.right)) - x;
    const height = Math.min(innerHeight, Math.ceil(box.bottom)) - y;
    if (width <= 0 || height <= 0) return 'missing';
    const root = this.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(x + width / 2, y + height / 2);
    return hit && this.contains(hit) ? { x, y, width, height } : 'missing';
  }
  if (this.closest('[inert], [aria-disabled=true]') || this.matches(':disabled')) return 'action';
  this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (action.kind === 'click' || action.kind === 'hover') {
    const { x, y, width, height } = this.getBoundingClientRect();
    const point = { x: x + width / 2, y: y + height / 2 };
    const root = this.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(point.x, point.y);
    if (!hit || !this.contains(hit)) return 'action';
    if (unsafe(hit)) return 'unsafe';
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
    if (unsafe(this)) return 'unsafe';
    if (action.kind === 'press') return 'ok';
    if (action.kind !== 'fill' || !editable(this) || this.readOnly) return 'action';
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

async function targetObject(send: Send, executionContextId: number, backendNodeId: number) {
  const { object } = await send('DOM.resolveNode', {
    backendNodeId,
    executionContextId,
    objectGroup: 'proof-screen',
  });
  if (!object.objectId) throw new Error();
  return object.objectId;
}

async function inspect(
  send: Send,
  context: string | number,
  step?: Inspection,
  guarded = false,
): Promise<Step> {
  const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
    ...(typeof context === 'string' ? { objectId: context } : { executionContextId: context }),
    functionDeclaration: inspectTarget.toString(),
    arguments: step ? [{ value: step }, { value: guarded }] : [],
    returnByValue: true,
  });
  if (exceptionDetails || !result.value) throw new Error();
  return result.value;
}

async function safeContext(send: Send) {
  const executionContextId = await prepareProofFrame(send);
  if ((await inspect(send, executionContextId, 'fields', true)) !== 'ok') return;
  const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
    executionContextId,
    functionDeclaration: visibleText.toString(),
    returnByValue: true,
  });
  if (exceptionDetails || typeof result.value !== 'string') throw new Error();
  const text = result.value;
  if (redactCredentials(text) === text) return { executionContextId, text };
}

function validText(value: string, max: number) {
  return typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cs}]/u.test(value);
}

async function observe(send: Send, firstId: number) {
  const context = await safeContext(send);
  if (!context) return;
  const { executionContextId, text } = context;
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const { nodes } = await send('Accessibility.queryAXTree', { nodeId: root.nodeId });
  const elements: GuideView['elements'] = [];
  let examined = 0;
  for (const node of nodes) {
    const name = node.name?.value;
    const role = node.role?.value;
    if (
      node.ignored ||
      !node.backendDOMNodeId ||
      typeof role !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(role) ||
      ['RootWebArea', 'StaticText', 'InlineTextBox', 'ListMarker'].includes(role) ||
      !validText(name, 160) ||
      !name.trim()
    )
      continue;
    if (++examined > 256) break;
    const objectId = await targetObject(send, executionContextId, node.backendDOMNodeId);
    if ((await inspect(send, objectId)) !== 'ok') continue;
    elements.push({ id: firstId + elements.length, role, name });
    if (elements.length === 64) break;
  }
  await send('Runtime.releaseObjectGroup', { objectGroup: 'proof-screen' });
  return { elements, text };
}

function resolveChoice(
  choice: GuideDecision,
  elements: GuideView['elements'],
  screen: ScreenProposal,
  actions: ScreenAction[],
): Failure | 'wait' | ScreenAction | ScreenProposal {
  const { kind } = choice;
  const only = (...fields: string[]) =>
    Object.keys(choice).every((key) => key === 'kind' || fields.includes(key));
  if (kind === 'stop') return 'action';
  if (kind === 'wait') return only() ? 'wait' : 'unsafe';
  const element = elements.find(({ id }) => id === choice.id);
  if (!element && (kind !== 'capture' || choice.id !== undefined)) return 'action';
  const target = element && { role: element.role, name: element.name };
  if (kind === 'capture') {
    if (
      !only('id', 'focus', 'reason') ||
      !validText(choice.focus, 120) ||
      !choice.focus.trim() ||
      !validText(choice.reason, 160) ||
      !choice.reason.trim()
    )
      return 'unsafe';
    return {
      route: screen.route,
      files: screen.files,
      focus: choice.focus,
      reason: choice.reason,
      actions,
      ...(target && { ready: target }),
    };
  }
  if (!target || actions.length >= 8) return 'action';
  if ((kind === 'click' || kind === 'hover') && only('id')) return { kind, ...target };
  if ((kind === 'fill' || kind === 'select') && only('id', 'value') && validText(choice.value, 80))
    return { kind, ...target, value: choice.value };
  if (kind === 'press' && only('id', 'key') && Object.hasOwn(keyCodes, choice.key))
    return { kind, ...target, key: choice.key };
  return 'unsafe';
}

async function locate(
  send: Send,
  target: ScreenAction | NonNullable<ScreenProposal['ready']>,
  guarded: boolean,
  framing?: 'frame' | 'bounds',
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
    role: target.role,
  });
  const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  let match: string | undefined;
  for (const exact of [true, false]) {
    for (const node of nodes) {
      const name = node.name?.value;
      if (
        node.ignored ||
        !node.backendDOMNodeId ||
        node.role?.value !== target.role ||
        typeof name !== 'string' ||
        (exact ? name !== target.name : normalize(name) !== normalize(target.name))
      )
        continue;
      const objectId = await targetObject(send, executionContextId, node.backendDOMNodeId);
      if ((await inspect(send, objectId)) !== 'ok') continue;
      if (match) return 'ambiguous';
      match = objectId;
    }
    if (match) break;
  }
  if (!match) return 'missing';
  if (framing) return inspect(send, match, framing, guarded);
  if ('kind' in target) return inspect(send, match, target, guarded);
  return guarded ? inspect(send, match, 'ready', true) : 'ok';
}

async function interact(
  send: Send,
  action: ScreenAction,
  session: ScreenSession,
  signal?: AbortSignal,
): Promise<Failure | undefined> {
  const result = await locate(send, action, session.guarded);
  signal?.throwIfAborted();
  if (session.failure) return session.failure;
  if (typeof result === 'object') {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...result });
    if (action.kind === 'click') {
      if (session.guarded) {
        const current = await locate(send, action, true);
        if (typeof current !== 'object')
          return current === 'ok' || current === 'missing' ? 'action' : current;
        if (current.x !== result.x || current.y !== result.y) return 'action';
        signal?.throwIfAborted();
        if (session.failure) return session.failure;
      }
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

type Frame = { stability: Stability } & ({ image: Buffer } | { pngBase64: string });

function encoded(frame: Frame) {
  return 'image' in frame ? frame.image.toString('base64') : frame.pngBase64;
}

export async function runScreen<T extends Frame>(
  session: ScreenSession,
  screen: ScreenProposal,
  send: Send,
  settle: (longWait?: boolean) => Promise<T>,
  {
    timeoutMs,
    previous,
    signal,
    guide,
  }: {
    timeoutMs: number;
    previous?: boolean;
    signal?: AbortSignal;
    guide?: ScreenGuide;
  },
): Promise<{ frame?: T; observation: ScreenObservation }> {
  let stage: Failure = 'ready';
  let lastStable: T | undefined;
  const stopped = async (reason: Failure) => {
    const observation = session.observation(reason);
    if (!previous && !guide && lastStable) observation.lastStablePng = encoded(lastStable);
    if (session.guarded && !previous && !guide && reason !== 'unsafe' && !signal?.aborted) {
      const view = await bounded(observe(send, 1), Math.min(timeoutMs, 1000), signal).catch(
        () => undefined,
      );
      if (view)
        observation.visibleElements = view.elements
          .slice(0, 24)
          .map(({ role, name }) => ({ role, name }));
    }
    return { observation };
  };
  const check = async (frame: T): Promise<Failure | undefined> => {
    if (frame.stability !== 'stable' || session.failure) return 'unstable';
    if (
      session.guarded &&
      !guide &&
      (await bounded(safeContext(send), timeoutMs, signal)) === undefined
    )
      return 'unsafe';
    if (session.failure) return session.failure;
    if (!session.observation().blockedWriteRequests) lastStable = frame;
  };
  try {
    let nextId = 1;
    const actions: ScreenAction[] = [];
    const settleStep = () =>
      settle(
        session.guarded &&
          !guide &&
          !screen.ready &&
          timeoutMs >= LONG_WAIT_MS &&
          !screen.focusTarget &&
          actions.length === (screen.actions?.length ?? 0),
      );
    let frame = await settleStep();
    for (;;) {
      signal?.throwIfAborted();
      const problem = await check(frame);
      if (problem) return stopped(problem);
      stage = 'action';
      let action = screen.actions?.[actions.length];
      if (guide) {
        const view = await bounded(observe(send, nextId), timeoutMs, signal);
        signal?.throwIfAborted();
        if (session.failure) return stopped(session.failure);
        if (!view) return stopped('unsafe');
        nextId += view.elements.length;
        const decision = await bounded(
          guide({
            ...view,
            elements: structuredClone(view.elements),
            actions: structuredClone(actions),
            pngBase64: encoded(frame),
          }),
          90_000,
          signal,
        );
        signal?.throwIfAborted();
        if (session.failure) return stopped(session.failure);
        const choice = resolveChoice(decision, view.elements, screen, actions);
        if (typeof choice === 'string') {
          if (choice !== 'wait') return stopped(choice);
          await delay(1500, undefined, { signal });
        } else if ('route' in choice) {
          if (choice.ready) {
            const match = await bounded(locate(send, choice.ready, true), timeoutMs, signal);
            if (match !== 'ok') return stopped(typeof match === 'string' ? match : 'ready');
          }
          if (session.failure) return stopped(session.failure);
          return { frame, observation: { guided: choice } };
        } else action = choice;
      } else if (!action) break;
      if (action) {
        session.interacting = true;
        const failure = await bounded(interact(send, action, session, signal), timeoutMs, signal);
        if (session.failure) return stopped(session.failure);
        if (failure === 'missing' && !guide && (previous || !session.guarded))
          return { frame, observation: session.observation(failure) };
        if (failure) return stopped(failure);
        actions.push(action);
      }
      stage = 'ready';
      frame = await settleStep();
    }
    if (screen.ready) {
      stage = 'ready';
      const waitMs = previous ? 3000 : timeoutMs;
      const pollMs = 50;
      const deadline = performance.now() + waitMs;
      for (;;) {
        signal?.throwIfAborted();
        if (session.failure) return stopped(session.failure);
        const remaining = deadline - performance.now();
        if (previous && remaining <= pollMs) {
          if (remaining > 0) await delay(remaining, undefined, { signal });
          break;
        }
        if (remaining <= 0) return stopped('ready');
        const match = await bounded(locate(send, screen.ready, session.guarded), remaining, signal);
        if (match === 'ambiguous' || match === 'unsafe') return stopped(match);
        if (match === 'ok') break;
        if (match !== 'missing') return stopped('ready');
        await delay(pollMs, undefined, { signal });
      }
      frame = await settle();
      const problem = await check(frame);
      if (problem) return stopped(problem);
      const match = await bounded(locate(send, screen.ready, session.guarded), waitMs, signal);
      if (session.failure) return stopped(session.failure);
      if (previous && match === 'missing')
        return { frame, observation: { ...session.observation(), readyOnlyAfter: true } };
      if (match !== 'ok') return stopped(match === 'ambiguous' ? match : 'ready');
    }
    const target =
      screen.focusTarget ?? (screen.ready && 'role' in screen.ready ? screen.ready : undefined);
    if (target) {
      const framed = await bounded(
        locate(send, target, session.guarded, 'frame'),
        timeoutMs,
        signal,
      );
      if (previous && framed === 'missing')
        return { frame, observation: session.observation('missing') };
      if (typeof framed === 'string') return stopped(framed === 'ok' ? 'ready' : framed);
      frame = await settle();
      const problem = await check(frame);
      if (problem) return stopped(problem);
      const box = await bounded(locate(send, target, session.guarded, 'bounds'), timeoutMs, signal);
      if (typeof box === 'string' || !box.width || !box.height)
        return stopped(box === 'ambiguous' ? 'ambiguous' : 'ready');
      return {
        frame,
        observation: {
          ...session.observation(),
          focusBox: { x: box.x, y: box.y, width: box.width, height: box.height },
        },
      };
    }
    return { frame, observation: session.observation() };
  } catch {
    signal?.throwIfAborted();
    return stopped(stage);
  }
}
