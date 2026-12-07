import type { PreviewControlState } from '../../../packages/contracts/src/preview-control.ts';
import type { BrowserTabs } from './browser-tabs.ts';

type PreviewBrowserMessage =
  | {
      type: 'preview-browser-open';
      requestId: string;
      sessionId: string;
      leaseId: string;
      target: unknown;
      connectionId: string;
    }
  | { type: 'preview-browser-command'; leaseId: string; connectionId: string; message: unknown }
  | { type: 'preview-browser-detach'; leaseId: string; connectionId: string }
  | {
      type: 'preview-browser-state';
      requestId: string;
      state: PreviewControlState;
      viewerId: string | null;
    }
  | { type: 'preview-browser-close'; requestId: string; leaseId: string };

export function forwardPreviewBrowser(
  tabs: BrowserTabs,
  raw: unknown,
  send: (message: object) => void,
) {
  if (!raw || typeof raw !== 'object') return false;
  const request = raw as PreviewBrowserMessage;
  const reply = async (requestId: string, run: () => unknown) => {
    let ok = false;
    try {
      await run();
      ok = true;
    } finally {
      send({ type: 'preview-browser-reply', requestId, ok });
    }
  };
  switch (request.type) {
    case 'preview-browser-open':
      void reply(request.requestId, () =>
        tabs.connectPreviewBrowser(
          request.sessionId,
          request.leaseId,
          request.target,
          request.connectionId,
          (message) =>
            send({ type: 'preview-browser-message', connectionId: request.connectionId, message }),
          () => send({ type: 'preview-browser-detached', connectionId: request.connectionId }),
        ),
      ).catch(() => {});
      break;
    case 'preview-browser-command':
      tabs.previewBrowserCommand(request.leaseId, request.connectionId, request.message);
      break;
    case 'preview-browser-detach':
      tabs.detachPreviewBrowser(request.leaseId, request.connectionId);
      break;
    case 'preview-browser-state':
      void reply(request.requestId, () =>
        tabs.applyPreviewControl(request.state, request.viewerId),
      ).catch(() => {});
      break;
    case 'preview-browser-close':
      void reply(request.requestId, () => tabs.endPreviewBrowser(request.leaseId)).catch(() => {});
      break;
    default:
      return false;
  }
  return true;
}
