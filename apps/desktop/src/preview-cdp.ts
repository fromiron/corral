import type { WebContents } from 'electron';
import { type DesktopPreviewTarget, previewRequestAllowed } from './preview-policy.ts';

const PAGE_SESSION = 'preview-page';
const PAGE_COMMANDS = new Set([
  'DOM.describeNode',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.resolveNode',
  'DOM.scrollIntoViewIfNeeded',
  'Emulation.clearDeviceMetricsOverride',
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setVisibleSize',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
  'Input.dispatchTouchEvent',
  'Input.insertText',
  'Log.enable',
  'Network.enable',
  'Page.addScriptToEvaluateOnNewDocument',
  'Page.bringToFront',
  'Page.captureScreenshot',
  'Page.createIsolatedWorld',
  'Page.enable',
  'Page.getFrameTree',
  'Page.getLayoutMetrics',
  'Page.handleJavaScriptDialog',
  'Page.navigate',
  'Page.setLifecycleEventsEnabled',
  'Runtime.callFunctionOn',
  'Runtime.enable',
  'Runtime.evaluate',
  'Runtime.releaseObject',
  'Runtime.releaseObjectGroup',
]);

type Command = {
  id: number;
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
};

export function previewCdp(
  contents: WebContents,
  target: DesktopPreviewTarget,
  send: (message: object) => void,
  detached: () => void,
) {
  const debug = contents.debugger;
  let announced = false;
  let framed = false;
  let closed = false;
  const pending: object[] = [];
  const info = async () => {
    const { targetInfo } = await debug.sendCommand('Target.getTargetInfo');
    return {
      targetId: targetInfo.targetId,
      type: 'page',
      title: contents.getTitle(),
      url: contents.getURL(),
      attached: true,
      canAccessOpener: false,
      browserContextId: 'preview',
    };
  };
  const event = (_: unknown, method: string, params: unknown, sessionId: string) => {
    if (
      closed ||
      !announced ||
      sessionId ||
      !/^(Page|Runtime|Network|Inspector)\./.test(method) ||
      /^Runtime\.(consoleAPICalled|exceptionThrown|exceptionRevoked)$/.test(method)
    )
      return;
    const message = { method, params, sessionId: PAGE_SESSION };
    if (framed) send(message);
    else if (pending.length < 128) pending.push(message);
  };
  debug.on('message', event);
  debug.once('detach', detached);
  return {
    async command(value: unknown) {
      if (closed || !value || typeof value !== 'object') return;
      const { id, method, params = {}, sessionId } = value as Command;
      if (!Number.isSafeInteger(id) || typeof method !== 'string') return;
      const route = sessionId ? { sessionId } : {};
      try {
        let result: object = {};
        let announce: object | undefined;
        if (!sessionId) {
          if (method === 'Browser.getVersion')
            result = {
              protocolVersion: '1.3',
              product: `Chrome/${process.versions.chrome}`,
              revision: '',
              userAgent: contents.getUserAgent(),
            };
          else if (method === 'Target.setAutoAttach' && !announced) {
            announce = {
              sessionId: PAGE_SESSION,
              targetInfo: await info(),
              waitingForDebugger: false,
            };
            announced = true;
          } else if (method === 'Target.getTargetInfo')
            result = {
              targetInfo: {
                targetId: 'browser',
                type: 'browser',
                url: '',
                title: '',
                attached: true,
              },
            };
          else if (method !== 'Target.setAutoAttach')
            throw new Error('Browser command unavailable for this preview');
        } else if (sessionId !== PAGE_SESSION) {
          throw new Error('Unknown preview target');
        } else if (method === 'Target.getTargetInfo') {
          result = { targetInfo: await info() };
        } else if (
          method !== 'Target.setAutoAttach' &&
          method !== 'Runtime.runIfWaitingForDebugger'
        ) {
          if (!PAGE_COMMANDS.has(method))
            throw new Error('Page command unavailable for this preview');
          if (method === 'Page.navigate' && !previewRequestAllowed(target, String(params.url)))
            throw new Error('Navigation is outside this preview');
          if (method === 'Page.bringToFront') {
            send({ id, ...route, result });
            return;
          }
          if (method === 'Runtime.enable') await debug.sendCommand('Runtime.disable');
          result = await debug.sendCommand(method, params);
        }
        if (closed) return;
        send({ id, ...route, result });
        if (announce) send({ method: 'Target.attachedToTarget', params: announce });
        if (method === 'Page.getFrameTree') {
          framed = true;
          for (const message of pending.splice(0)) send(message);
        }
      } catch {
        if (!closed)
          send({
            id,
            ...route,
            error: { code: -32000, message: 'Preview target refused the browser command' },
          });
      }
    },
    close() {
      closed = true;
      debug.off('message', event);
      debug.off('detach', detached);
    },
  };
}
