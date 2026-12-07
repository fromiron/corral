import { createRequire } from 'node:module';
import { PipeTransport } from '@earendil-works/pi-mcp';
import type { createConnection as createMcpConnection } from '@playwright/mcp';

type Context = Awaited<ReturnType<NonNullable<Parameters<typeof createMcpConnection>[1]>>>;

export interface SharedPreviewTransport {
  send(message: object): void;
  close(): void;
  onmessage?: (message: object) => void;
  onclose?: (reason?: string) => void;
}

export async function createSharedPreviewBrowserTransport(
  target: SharedPreviewTransport,
  directory: string,
) {
  const { createConnection } = await import('@playwright/mcp');
  const require = createRequire(import.meta.resolve('@playwright/mcp'));
  const { chromium } = require('playwright') as {
    chromium: {
      connectOverCDP(
        transport: SharedPreviewTransport,
        options: { noDefaults: boolean; timeout: number },
      ): Promise<{ contexts(): Context[]; close(): Promise<void> }>;
    };
  };
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  const server = await createConnection(
    {
      browser: { isolated: false },
      capabilities: ['testing'],
      webmcp: false,
      outputDir: directory,
      imageResponses: 'allow',
      filePaths: 'relative',
      codegen: 'none',
      snapshot: { mode: 'none' },
      timeouts: { action: 5000, navigation: 10000, expect: 1000 },
    },
    async () => {
      try {
        browser ??= await chromium.connectOverCDP(target, { noDefaults: true, timeout: 15000 });
        const context = browser.contexts()[0];
        if (!context) throw new Error('Preview page context unavailable');
        return context;
      } catch (error) {
        target.close();
        throw error;
      }
    },
  );
  return new PipeTransport({
    maxMessageBytes: 2 * 1024 * 1024,
    async open({ onStdout }) {
      let finish = () => {};
      const exited = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const host: { onmessage?: (message: object) => void } = {};
      const close = () => {
        target.close();
        void Promise.allSettled([server.close(), browser?.close()]).then(() => finish());
      };
      await server.connect(
        Object.assign(host, {
          start: async () => {},
          close: async () => {},
          send: async (message: object) => onStdout(Buffer.from(`${JSON.stringify(message)}\n`)),
        }),
      );
      return {
        write: (data) => host.onmessage?.(JSON.parse(Buffer.from(data).toString('utf8'))),
        closeStdin: close,
        close,
        exited,
      };
    },
  });
}
