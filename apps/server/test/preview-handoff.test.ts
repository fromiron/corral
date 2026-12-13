import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Gate } from '@corral/testkit';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { createDesktopPreviewChannel } from '../src/preview/desktop-channel.ts';
import { registerPreviewRoutes } from '../src/preview/routes.ts';
import { PreviewService } from '../src/preview/service.ts';
import { PreviewToolsBroker } from '../src/preview/tools.ts';

const electron = process.env.CORRAL_PREVIEW_HANDOFF_ELECTRON ?? '';
const sessionId = 'session_main';
const runId = 'run_preview';
const cancellation = { aborted: false, onCancel: () => () => {} };

type BrowserPacket = {
  type: string;
  connectionId: string;
  message?: {
    id?: number;
    method?: string;
    params?: { context?: { auxData?: { isDefault?: boolean } } };
  };
};

async function filesUnder(directory: string) {
  const files = await readdir(directory, { recursive: true, withFileTypes: true });
  return Promise.all(
    files
      .filter((entry) => entry.isFile())
      .map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
  );
}

it('a timed out or revoked desktop connection discards late replies and queued commands', async () => {
  vi.useFakeTimers();
  try {
    const posts: Record<string, unknown>[] = [];
    const channel = createDesktopPreviewChannel((post) =>
      posts.push(post as Record<string, unknown>),
    );
    const leaseId = 'lease_managed';
    const origin = 'http://127.0.0.2:1234';
    for (const ending of ['timeout', 'revocation']) {
      const target = channel.connect(sessionId, leaseId, {
        origin,
        url: origin,
        headers: {},
        webSocketOrigins: [],
        shared: true,
      });
      const closed = vi.fn();
      target.onclose = closed;
      target.send({ id: 1, method: 'Browser.getVersion' });
      const opening = posts.at(-1);
      expect(opening).toMatchObject({ type: 'preview-browser-open' });
      if (ending === 'timeout') {
        await vi.advanceTimersByTimeAsync(12_000);
      } else {
        const close = channel.close(leaseId);
        channel.receive({
          type: 'preview-browser-reply',
          requestId: posts.at(-1)?.requestId,
          ok: true,
        });
        await close;
      }
      expect.soft(closed).toHaveBeenCalledTimes(1);
      expect.soft(posts).toContainEqual({
        type: 'preview-browser-detach',
        connectionId: opening?.connectionId,
        leaseId,
      });
      channel.receive({ type: 'preview-browser-reply', requestId: opening?.requestId, ok: true });
      await vi.advanceTimersByTimeAsync(0);
      expect.soft(posts).not.toContainEqual(
        expect.objectContaining({
          type: 'preview-browser-command',
          connectionId: opening?.connectionId,
        }),
      );
    }
  } finally {
    vi.useRealTimers();
  }
});

function request(
  send: (message: object) => void,
  output: Interface,
  type: string,
  fields: object = {},
) {
  const id = crypto.randomUUID();
  return new Promise<unknown>((resolve, reject) => {
    const finish = (error?: Error, result?: unknown) => {
      output.off('line', receive);
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const receive = (line: string) => {
      const message = JSON.parse(line) as { id?: string; error?: string; result?: unknown };
      if (message.id === id)
        finish(message.error ? new Error(message.error) : undefined, message.result);
    };
    const timer = setTimeout(
      () => finish(new Error(`Electron test request ${type} timed out`)),
      8000,
    );
    output.on('line', receive);
    send({ type, id, ...fields });
  });
}

it.runIf(electron)(
  'an Electron viewer and the model use one managed preview page through handoff',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'corral-preview-handoff-'));
    await writeFile(join(root, 'local.html'), '<h1>Static only</h1>');
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(
      electron,
      [
        fileURLToPath(new URL('../../desktop/test/preview-handoff.mjs', import.meta.url)),
        root,
        '--disable-gpu',
      ],
      {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    );
    const output = createInterface({ input: child.stdout });
    const send = (message: object) => {
      if (!child.stdin.destroyed) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const ask = (type: string, fields?: object) => request(send, output, type, fields);
    const firstAttachment = new Gate();
    const connections: string[] = [];
    const detachedConnections: string[] = [];
    const initialPageBatch: BrowserPacket[] = [];
    let initialFrameTreeId: number | undefined;
    let coalescedInitialContext = false;
    const channel = createDesktopPreviewChannel((raw) => {
      const message = raw as BrowserPacket;
      if (message.type === 'preview-browser-open') {
        connections.push(message.connectionId);
        if (connections.length === 1) {
          firstAttachment.open();
          return;
        }
      }
      if (message.type === 'preview-browser-detach') detachedConnections.push(message.connectionId);
      if (
        message.type === 'preview-browser-command' &&
        message.connectionId === connections[1] &&
        message.message?.method === 'Page.getFrameTree'
      )
        initialFrameTreeId = message.message.id;
      send(raw);
    });
    output.on('line', (line) => {
      const message = JSON.parse(line) as BrowserPacket;
      if (
        message.type === 'preview-browser-message' &&
        message.connectionId === connections[1] &&
        (initialPageBatch.length ||
          (initialFrameTreeId !== undefined && message.message?.id === initialFrameTreeId))
      ) {
        initialPageBatch.push(message);
        if (
          message.message?.method === 'Runtime.executionContextCreated' &&
          message.message.params?.context?.auxData?.isDefault
        ) {
          coalescedInitialContext = true;
          for (const packet of initialPageBatch.splice(0)) channel.receive(packet);
        }
        return;
      }
      channel.receive(message);
    });
    child.once('close', channel.disconnect);
    child.stdin.on('error', channel.disconnect);
    let navigations = 0;
    const imageRequested = new Gate();
    const imageReady = new Gate();
    const app = createServer((req, res) => {
      if (req.url === '/held-image') {
        imageRequested.open();
        void imageReady.wait().then(() => res.writeHead(204).end());
        return;
      }
      res.setHeader('content-type', 'text/html').end(
        `<h1>Managed fixture</h1><label>Title <input value="initial"></label>
      <button onclick="this.textContent=this.textContent==='Confirm'?'Clicked by agent':'Clicked in background'">Confirm</button><output></output>
      <img src="/held-image" alt=""><script>document.cookie='owned=yes'; document.title='Document ${++navigations}'</script>`,
      );
    });
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    const port = (app.address() as { port: number }).port;
    const observations: unknown[] = [];
    const previews = new PreviewService({
      resolveRoot: async () => root,
      operationRun: async () => runId,
      attestConnection: async () => true,
      desktopBrowser: channel,
      observeControl: (_runId, observation) => observations.push(observation),
    });
    const broker = new PreviewToolsBroker(previews, {
      privateDirectory: join(root, 'private'),
      sessionOfRun: () => sessionId,
      directory: root,
    });
    const api = Fastify();
    registerPreviewRoutes(api, previews, {
      tools: broker,
      streams: new Set(),
      sessionExists: () => true,
    });
    let viewerId = '';
    output.on('line', (line) => {
      const message = JSON.parse(line) as { type?: string; id: string; fields: unknown[] };
      if (message.type !== 'test-viewer') return;
      if (message.fields[0] === 'connect')
        viewerId = (message.fields[3] as { viewerId: string }).viewerId;
      void broker.desktopControl(message.fields).then(
        (result) => send({ type: 'test-viewer-result', id: message.id, result }),
        (error: Error) =>
          send({ type: 'test-viewer-result', id: message.id, error: error.message }),
      );
    });
    try {
      const lease = await previews.start(sessionId, { operationId: 'command_managed', port });
      const { leaseId } = lease;
      const call = (
        effectId: string,
        tool: string,
        args: Record<string, unknown> = {},
        binding: object = {},
      ) =>
        broker
          .execute(
            {
              name: 'preview_action',
              runId,
              executionId: 'exec_browser',
              attemptNo: 1,
              effectId,
              args: { leaseId, tool, args, ...binding },
            },
            cancellation,
          )
          .catch((error: unknown) => {
            if (error instanceof Error && error.name === 'McpTimeoutError')
              throw new Error(`Preview action ${effectId} timed out`, { cause: error });
            throw error;
          });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const failed = call('expired_attachment', 'browser_snapshot').then(
          (response) => (response.result as { isError?: boolean }).isError === true,
          () => true,
        );
        await firstAttachment.wait();
        await vi.advanceTimersByTimeAsync(12_000);
        expect(detachedConnections).toEqual(connections);
        expect(await failed).toBe(true);
      } finally {
        vi.useRealTimers();
      }
      expect(previews.list(sessionId)).toContainEqual(
        expect.objectContaining({ leaseId, state: 'ready' }),
      );
      const retry = call('initial', 'browser_snapshot');
      void retry.catch(() => {});
      await expect.poll(() => connections).toHaveLength(2);
      expect(connections[1]).not.toBe(connections[0]);
      const initial = await retry;
      expect(JSON.stringify(initial.result)).toContain('initial');
      expect(coalescedInitialContext).toBe(true);
      await ask('test-open', {
        sessionId,
        leaseId,
        target: await previews.desktopTarget(sessionId, leaseId),
      });
      await imageRequested.wait();
      expect(await ask('test-loading')).toBe(true);
      imageReady.open();
      expect(await ask('test-context')).toEqual({
        title: expect.stringMatching(/^Document /),
        bridge: 'undefined',
        require: 'undefined',
        cookie: 'owned=yes',
      });
      expect(await ask('test-shield')).toBe(true);
      const controlUrl = `/api/v1/sessions/${sessionId}/previews/${leaseId}/control`;
      expect((await api.inject(`${controlUrl}/status?viewerId=${viewerId}`)).json()).toMatchObject({
        phase: 'agent',
        epoch: 0,
        snapshotRef: initial.snapshotRef,
      });
      const invalidTake = await api.inject({
        method: 'POST',
        url: `${controlUrl}/take`,
        payload: { viewerId, expectedEpoch: 99 },
      });
      expect(invalidTake.statusCode).toBe(409);
      expect(invalidTake.json()).toEqual({
        code: 'BrowserControlInterrupted',
        reason: 'epochMismatch',
      });
      const active = call('await_marker', 'browser_wait_for', { text: 'Drain marker' });
      const stale = expect(call('old_snapshot', 'browser_snapshot')).rejects.toMatchObject({
        name: 'BrowserControlInterrupted',
        reason: 'epochMismatch',
      });
      const taking = ask('test-control', { action: 'take', epoch: 0 });
      await expect
        .poll(async () => {
          const status = await ask('test-status');
          return (status as { phase?: string }).phase;
        })
        .toBe('taking');
      await ask('test-unblock');
      await Promise.all([active, stale, taking]);
      expect(await ask('test-shield')).toBe(false);
      expect(await ask('test-save-login', { source: 'managed' })).toEqual({ saved: 1 });

      const edit = 'Unsaved native viewer edit';
      expect(await ask('test-edit', { text: edit })).toBe(edit);
      const diagnostic = 'private-human-console-fixture';
      const exception = 'private-human-exception-fixture';
      await ask('test-diagnostic', { diagnostic, exception });
      const released = await ask('test-control', { action: 'release', epoch: 1 });
      expect(released).toMatchObject({ phase: 'agent', epoch: 2, snapshotRef: expect.any(String) });
      expect(await ask('test-shield')).toBe(true);
      const fresh = await call('fresh_snapshot', 'browser_snapshot', { boxes: false });
      expect(JSON.stringify(fresh)).toContain(edit);
      expect(fresh).toMatchObject({ private: true, recordedResult: { private: true } });
      const rawRecord = await broker.evidence(sessionId, String(fresh.evidenceId));
      assert(rawRecord);
      expect(JSON.parse(rawRecord.bytes.toString('utf8'))).toMatchObject({
        private: true,
        tool: 'browser_snapshot',
      });
      expect(JSON.stringify(fresh.recordedResult)).not.toContain(edit);
      expect(fresh.snapshotRef).toBe((released as { snapshotRef: string }).snapshotRef);
      const binding = { expectedEpoch: fresh.epoch, snapshotRef: fresh.snapshotRef };
      const picture = await call('private_capture', 'browser_take_screenshot', {}, binding);
      expect(picture).toMatchObject({ private: true, recordedResult: { private: true } });
      const image = (
        picture.result as { content: { type: string; private?: boolean; evidenceId?: string }[] }
      ).content.find((item) => item.type === 'image');
      expect(image).toMatchObject({ private: true, evidenceId: expect.any(String) });
      assert(image?.evidenceId);
      expect((await broker.evidence(sessionId, image.evidenceId))?.contentType).toMatch(/^image\//);

      const verified = await call(
        'verify_edit',
        'browser_verify_value',
        {
          type: 'textbox',
          element: 'Title',
          target: 'input',
          value: edit,
        },
        binding,
      );
      expect(verified.result).not.toHaveProperty('isError', true);
      const clicked = await call(
        'click',
        'browser_click',
        { target: 'button', element: 'Confirm' },
        binding,
      );
      expect(clicked.result, JSON.stringify(clicked.result)).not.toHaveProperty('isError', true);
      expect(await ask('test-button')).toBe('Clicked by agent');
      await expect(
        call('outside', 'browser_navigate', { url: `http://127.0.0.1:${port}/` }, binding),
      ).rejects.toThrow('outside the owned origin');
      expect(observations).toEqual([
        { type: 'preview.control_taken', payload: { leaseId, epoch: 1, at: expect.any(String) } },
        {
          type: 'preview.control_released',
          payload: {
            leaseId,
            epoch: 2,
            at: expect.any(String),
            reason: 'returned',
            snapshotRef: (released as { snapshotRef: string }).snapshotRef,
          },
        },
      ]);
      expect(JSON.stringify(observations)).not.toContain(edit);

      channel.receive({ type: 'preview-browser-detached', connectionId: connections[1] });
      const reconnected = await call('after_transport_loss', 'browser_snapshot');
      expect(connections).toHaveLength(3);
      expect(new Set(connections).size).toBe(3);
      expect(JSON.stringify(reconnected.result)).toContain(edit);

      await ask('test-control', { action: 'take', epoch: 2 });
      await ask('test-detach');
      await expect
        .poll(() => observations.at(-1))
        .toMatchObject({
          type: 'preview.control_released',
          payload: { reason: 'disconnected', epoch: 4 },
        });
      const detached = await call('after_detach', 'browser_snapshot', {
        target: 'input',
        depth: 1,
        boxes: true,
      });
      expect(JSON.stringify(detached.result)).toContain(edit);
      expect.soft(JSON.stringify(detached.result)).toContain('[box=');
      expect.soft(JSON.stringify(detached.result)).not.toContain('Managed fixture');
      const detachedInterval = observations.at(-1) as { payload: { snapshotRef: string } };
      expect.soft(detached.snapshotRef).not.toBe(detachedInterval.payload.snapshotRef);
      const background = await call(
        'background_click',
        'browser_click',
        { target: 'button', element: 'Clicked by agent' },
        { expectedEpoch: detached.epoch, snapshotRef: detached.snapshotRef },
      );
      expect(background.result, JSON.stringify(background.result)).not.toHaveProperty(
        'isError',
        true,
      );
      expect(await ask('test-button')).toBe('Clicked in background');
      await ask('test-general', { url: `http://127.0.0.1:${port}/` });
      expect(await ask('test-save-login', { source: 'page' })).toEqual({ saved: 2 });
      const staticLease = await previews.start(sessionId, { path: 'local.html', runId });
      for (const [sid, lid] of [
        [sessionId, staticLease.leaseId],
        [sessionId, 'ordinary_browser_tab'],
        ['session_other', leaseId],
      ]) {
        const response = await api.inject({
          method: 'POST',
          url: `/api/v1/sessions/${sid}/previews/${lid}/control/take`,
          payload: { viewerId: 'viewer_unknown', expectedEpoch: 0 },
        });
        expect(response.statusCode).toBe(404);
      }

      await ask('test-open', {
        sessionId,
        leaseId,
        target: await previews.desktopTarget(sessionId, leaseId),
      });
      await ask('test-control', { action: 'take', epoch: 4 });
      await previews.stop(sessionId, leaseId);
      await expect(call('after_revocation', 'browser_snapshot')).rejects.toMatchObject({
        reason: 'closed',
      });
      await expect(
        call('fresh_snapshot', 'browser_snapshot', { boxes: false }),
      ).rejects.toMatchObject({ reason: 'closed' });
      expect(await ask('test-status')).toMatchObject({ phase: 'closed' });
      const abandoned = await api.inject({
        method: 'POST',
        url: `${controlUrl}/release`,
        payload: { viewerId, expectedEpoch: 5 },
      });
      expect(abandoned.statusCode).toBe(410);
      expect(abandoned.json()).toEqual({ code: 'BrowserControlInterrupted', reason: 'closed' });
      expect(observations.at(-1)).toMatchObject({
        type: 'preview.control_released',
        payload: { reason: 'revoked', epoch: 6, snapshotRef: null },
      });
      expect(await previews.desktopTarget(sessionId, leaseId)).toBeNull();
      const evidence = await filesUnder(join(root, 'evidence'));
      const logs = await filesUnder(
        join(
          root,
          'private',
          'browsers',
          createHash('sha256').update(sessionId).digest('hex'),
          leaseId,
        ),
      );
      const restricted = await filesUnder(join(root, 'private', 'evidence'));
      expect(evidence.some((record) => record.includes('private_capture'))).toBe(false);
      expect(restricted.some((record) => record.includes('private_capture'))).toBe(true);
      expect(restricted.some((record) => record.includes(edit))).toBe(false);
      expect(restricted.some((record) => record.includes('fresh_snapshot'))).toBe(true);
      await broker.removePrivateEvidence(sessionId);
      expect(await broker.evidence(sessionId, String(fresh.evidenceId))).toBeNull();
      for (const value of [edit, diagnostic, exception]) {
        expect
          .soft(
            [...evidence, ...restricted].some((record) => record.includes(value)),
            'preview evidence',
          )
          .toBe(false);
        expect
          .soft(
            logs.some((record) => record.includes(value)),
            'Playwright output',
          )
          .toBe(false);
      }
    } finally {
      imageReady.open();
      try {
        await previews.dispose();
        await broker.dispose();
        await api.close();
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.stdin.end();
          const kill = setTimeout(() => child.kill('SIGKILL'), 2000);
          await once(child, 'close');
          clearTimeout(kill);
        }
        app.closeAllConnections();
        await new Promise<void>((resolve) => app.close(() => resolve()));
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    }
  },
  60000,
);
