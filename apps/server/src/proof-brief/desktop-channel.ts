import { randomUUID } from 'node:crypto';
import type { ScreenProposal, VisualScenarioConfig } from '@corral/contracts';
import type { ScreenObservation, SessionClock, Stability } from './browser.ts';
import type { GuideDecision, GuideView, ScreenGuide } from './screen-guide.ts';

type Identity = { browserKind: 'electron-chromium'; browserVersion: string };
type Preflight =
  | ({ available: true; platform: string } & Identity)
  | { available: false; reason: string; platform: string };
type Request = {
  url: string;
  proxyUrl: string;
  allowedOrigin: string;
  variants: {
    viewport: VisualScenarioConfig['viewports'][number];
    theme: VisualScenarioConfig['themes'][number];
  }[];
  ready: VisualScenarioConfig['readiness'];
  component?: VisualScenarioConfig['component'];
  screens?: ScreenProposal[];
  variantIndices?: number[];
  previous?: boolean;
  guidedReplay?: boolean;
  clock?: SessionClock;
  stabilize?: boolean;
  longWait?: boolean;
  shortWait?: boolean;
};
type Result = Identity & {
  images: {
    pngBase64: string;
    width: number;
    height: number;
    stability: Stability;
    observation?: ScreenObservation;
    blockedExternalRequests?: number;
  }[];
  cleanupConfirmed: boolean;
};
export interface DesktopProofCapture {
  preflight(signal?: AbortSignal): Promise<Preflight>;
  capture(
    request: Request,
    signal?: AbortSignal,
    requestId?: string,
    guide?: ScreenGuide,
  ): Promise<Result>;
}

type Reply = {
  type?: string;
  requestId?: string;
  stepId?: number;
  view?: GuideView;
  ok?: boolean;
  result?: unknown;
  error?: { code: string; stage: string; cleanupConfirmed: boolean };
};

export function createDesktopProofCaptureChannel(post: (message: object) => void) {
  const replies = new Map<string, (reply?: Reply) => void>();
  let connected = true;
  function ask<T>(requestId: string, capture?: Request, signal?: AbortSignal, guide?: ScreenGuide) {
    return new Promise<T>((resolve, reject) => {
      let stopping = false;
      let timer: NodeJS.Timeout;
      const finish = (reply?: Reply) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        replies.delete(requestId);
        if (!stopping && reply?.ok === true && reply.result) resolve(reply.result as T);
        else {
          const preflightClean =
            !capture &&
            reply?.ok === true &&
            typeof reply.result === 'object' &&
            reply.result !== null &&
            (reply.result as { reason?: string }).reason !== 'cleanup_unconfirmed';
          reject(
            Object.assign(new Error('Desktop proof capture unavailable'), {
              code: reply?.error?.code ?? (stopping ? 'aborted' : 'disconnected'),
              stage: reply?.error?.stage ?? 'browser',
              cleanupConfirmed:
                reply?.ok === true
                  ? capture
                    ? (reply.result as Result | undefined)?.cleanupConfirmed === true
                    : preflightClean
                  : reply?.error?.cleanupConfirmed === true,
            }),
          );
        }
      };
      const abort = () => {
        if (stopping) return;
        stopping = true;
        clearTimeout(timer);
        timer = setTimeout(finish, 12_000);
        try {
          post({ type: 'proof-capture-abort', requestId });
        } catch {
          finish();
        }
      };
      let nextStep = 1;
      let deciding = false;
      const receive = (reply?: Reply) => {
        if (reply?.type !== 'proof-capture-view') return finish(reply);
        const { stepId, view } = reply;
        if (!guide || !view || stepId !== nextStep || deciding || stopping) return;
        deciding = true;
        const choose = async () => {
          let decision: GuideDecision;
          try {
            decision = await guide(view);
          } catch {
            decision = { kind: 'stop' };
          }
          if (stopping || replies.get(requestId) !== receive) return;
          nextStep++;
          deciding = false;
          post({ type: 'proof-capture-choice', requestId, stepId, decision });
        };
        void choose().catch(abort);
      };
      if (!connected) return finish();
      if (signal?.aborted)
        return finish({ error: { stage: 'other', code: 'aborted', cleanupConfirmed: true } });
      const steps =
        capture?.screens?.reduce(
          (sum, screen) => sum + 1 + (screen.actions?.length ?? 0) + Number(!!screen.ready),
          0,
        ) ?? 1;
      timer = setTimeout(
        abort,
        15_000 +
          (guide ? 90_000 : 0) +
          (capture ? capture.variants.length * steps * (capture.ready.timeoutMs * 3 + 10_000) : 0),
      );
      signal?.addEventListener('abort', abort, { once: true });
      replies.set(requestId, receive);
      try {
        post(
          capture
            ? { type: 'proof-capture-run', requestId, capture, ...(guide && { guided: true }) }
            : { type: 'proof-capture-preflight', requestId },
        );
      } catch {
        finish();
      }
    });
  }
  const channel: DesktopProofCapture = {
    preflight: (signal) => ask<Preflight>(randomUUID(), undefined, signal),
    capture: (capture, signal, requestId = randomUUID(), guide) =>
      ask<Result>(requestId, capture, signal, guide),
  };
  return {
    ...channel,
    receive(value: unknown) {
      if (!value || typeof value !== 'object') return;
      const reply = value as Reply;
      if (
        (reply.type === 'proof-capture-reply' || reply.type === 'proof-capture-view') &&
        reply.requestId
      )
        replies.get(reply.requestId)?.(reply);
    },
    disconnect() {
      connected = false;
      for (const finish of replies.values()) finish();
    },
  };
}
