import { randomUUID } from 'node:crypto';
import type { PreviewControlState } from '@corral/contracts';
import type { ConnectOverCDPTransport } from 'playwright';
import type { DesktopPreviewTarget } from './service.ts';

export interface DesktopPreviewBrowser {
  connect(
    sessionId: string,
    leaseId: string,
    target: DesktopPreviewTarget,
    onDisconnect?: () => void,
  ): ConnectOverCDPTransport;
  update(state: PreviewControlState, viewerId: string | null): Promise<void>;
  close(leaseId: string): Promise<void>;
}

export function createDesktopPreviewChannel(post: (message: object) => void) {
  const replies = new Map<string, (ok: boolean) => void>();
  const transports = new Map<string, { leaseId: string; transport: ConnectOverCDPTransport }>();
  let connected = true;
  function ask(type: string, fields: object, signal?: AbortSignal) {
    if (!connected) return Promise.reject(new Error('Preview desktop disconnected'));
    const requestId = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        replies.delete(requestId);
        signal?.removeEventListener('abort', cancel);
        if (ok) resolve();
        else reject(new Error('Preview desktop unavailable'));
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, 12_000);
      replies.set(requestId, finish);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        post({ type, requestId, ...fields });
      } catch {
        finish(false);
      }
    });
  }
  const channel: DesktopPreviewBrowser = {
    connect(sessionId, leaseId, target, onDisconnect) {
      const connectionId = randomUUID();
      const attachment = new AbortController();
      let opened: Promise<void> | undefined;
      let closed = false;
      const transport: ConnectOverCDPTransport = {
        send(message) {
          if (closed) return;
          opened ??= ask(
            'preview-browser-open',
            { sessionId, leaseId, connectionId, target },
            attachment.signal,
          );
          void opened
            .then(() => {
              if (!closed)
                post({ type: 'preview-browser-command', connectionId, leaseId, message });
            })
            .catch(() => transport.close());
        },
        close() {
          if (closed) return;
          closed = true;
          attachment.abort();
          transports.delete(connectionId);
          if (connected) {
            try {
              post({ type: 'preview-browser-detach', connectionId, leaseId });
            } catch {}
          }
          onDisconnect?.();
          transport.onclose?.();
        },
      };
      transports.set(connectionId, { leaseId, transport });
      return transport;
    },
    update: (state, viewerId) => ask('preview-browser-state', { state, viewerId }),
    close(leaseId) {
      for (const entry of transports.values())
        if (entry.leaseId === leaseId) entry.transport.close();
      return connected ? ask('preview-browser-close', { leaseId }) : Promise.resolve();
    },
  };
  return {
    ...channel,
    receive(value: unknown) {
      if (!value || typeof value !== 'object') return;
      const message = value as {
        type?: string;
        requestId?: string;
        connectionId?: string;
        message?: object;
        ok?: boolean;
      };
      if (message.type === 'preview-browser-reply' && message.requestId)
        replies.get(message.requestId)?.(message.ok === true);
      const { connectionId, message: payload } = message;
      if (!connectionId) return;
      if (message.type === 'preview-browser-message' && payload)
        setImmediate(() => transports.get(connectionId)?.transport.onmessage?.(payload));
      if (message.type === 'preview-browser-detached')
        transports.get(connectionId)?.transport.close();
    },
    disconnect() {
      connected = false;
      for (const done of replies.values()) done(false);
      for (const { transport } of transports.values()) transport.close();
    },
  };
}
