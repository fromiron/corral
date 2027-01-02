import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpSseTransport, RestCorralRepository } from '@corral/client';
import type { RunEvent } from '@corral/contracts';
import { waitForProjection } from '@corral/core';
import { openDatabase, SqliteModelAttemptStore, SqliteRunStore } from '@corral/storage-sqlite';
import { FakeClock, Gate, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { startCompatibleEndpoint } from '@corral/testkit/endpoint';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageProfileStore } from '../src/images-generation/profiles.ts';
import { type CorralServer, startCorralServer } from '../src/index.ts';
import { assertOutsideWorkspace, ModelRegistry } from '../src/models/index.ts';
import type { GuideView } from '../src/proof-brief/screen-guide.ts';
import {
  canRetryScreens,
  createScreenRetry,
  mayOfferScreenRetry,
} from '../src/proof-brief/screen-retry.ts';
import {
  FAKE_PROFILES,
  FAKE_REDIRECT_BAD,
  FAKE_REDIRECT_OK,
  fakeOpenAI,
  fauxAssistantMessage,
} from '../src/testing.ts';
import { expectPrivatePermissions } from './fixtures/private-permissions.ts';

// OAuth/refresh cases perform several real Windows ACL-protected writes.
if (process.platform === 'win32') vi.setConfig({ testTimeout: 20_000 });

const TOKEN = 'test-bootstrap-token-0123456789abcdef';
const servers: CorralServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (name: string) => {
  const dir = mkdtempSync(join(tmpdir(), `corral-${name}-`));
  dirs.push(dir);
  return dir;
};

function makeFake(options: { env?: Record<string, string>; reasoningApi?: boolean } = {}) {
  const made = fakeOpenAI({ ...options, configDir: temp('config') });
  return { ...made, respond: () => made.answerWith('Live answer.') };
}

async function screenFixture({ file = 'index.html', profile = 'model-b' } = {}) {
  const directory = temp('screen');
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  git('init', '-q');
  const tree = (label: string) => {
    writeFileSync(join(directory, file), `private-unchanged-line\n<button>${label}</button>\n`);
    writeFileSync(join(directory, '.env'), `hidden-file-${label}`);
    git('add', '-f', file, '.env');
    return git('write-tree');
  };
  writeFileSync(join(directory, 'retired.html'), 'private-deleted');
  git('add', '-f', 'retired.html');
  const start = tree('Before');
  git('rm', '-q', '--cached', '-f', 'retired.html');
  const end = tree(
    'Apply coupon\n<img src="data:image/png;base64,private-image">\napi_key=private-credential\n/home/owner/private-file',
  );
  writeFileSync(join(directory, file), 'private-later-edits');
  const fake = makeFake({ env: { OPENAI_API_KEY: 'fixture' } });
  const registry = new ModelRegistry(fake.live.models, FAKE_PROFILES, fake.live);
  await registry.refreshStatus();
  const selected = registry.resolve(profile, 'live');
  if (!selected.ok) throw new Error(selected.reason);
  const snapshot = {
    mode: 'live',
    main: { modelProfile: profile },
    models: { [profile]: selected.snapshot },
  };
  const clock = new FakeClock();
  const db = openDatabase(join(directory, 'test.db'));
  db.exec(`INSERT INTO work_sessions (id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json)
      VALUES ('session','default','Test','',0,1,'x','x','[]');
    INSERT INTO project_auto_capture (project_id,binding_id,original_id,state,scope_hash,approval_ref,approved_recipe_json,revision,updated_at)
      VALUES ('default','binding','original','approved','scope','approval','{}',1,'x');`);
  db.prepare(`INSERT INTO runs (id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
      VALUES ('run','request','hash',?,'succeeded',1,'{}','x','default','session')`).run(
    JSON.stringify(snapshot),
  );
  db.prepare(`INSERT INTO result_run_targets (run_id,session_id,source,project_id,observation_id,lineage_json,start_tree,end_tree,end_confirmed)
      VALUES ('run','session','worktree','default','obs','{}',?,?,1)`).run(start, end);
  db.prepare(`INSERT INTO proof_auto_runs (run_id,session_id,project_id,binding_id,copy_generation,run_start_tree,run_end_tree,approval_revision,approval_ref,state,created_at,updated_at)
      VALUES ('run','session','default','binding',1,?,?,1,'approval','running','x','x')`).run(
    start,
    end,
  );
  const store = new SqliteModelAttemptStore(db);
  const coordinator = new SqliteRunStore(db);
  coordinator.putConversationTurn('run', {
    runId: 'run',
    status: 'succeeded',
    artifactVersionId: null,
    request: 'private-question',
    answer: 'New checkout label. Bearer private-answer',
  });
  registry.configureRequests({ store, acquire: async () => () => {} });
  const files = { resolvePreviewRoot: async () => directory };
  const deps = {
    db,
    coordinator,
    files,
    clock,
    timers: clock,
    registry,
    ids: new SequentialIdFactory(),
  };
  const previous = {
    route: '/checkout',
    focus: 'Discount',
    reason: 'Open coupon dialog',
    files: [file],
  };
  const controller = new AbortController();
  const input = {
    sessionId: 'session',
    runId: 'run',
    signal: controller.signal,
    previous: [previous],
    reason: 'missing',
    authorize: () => {},
  };
  const close = () => {
    registry.close();
    deps.db.close();
  };
  return { deps, store, fake, input, previous, controller, close };
}

function guideStep({ deps, input, previous }: Awaited<ReturnType<typeof screenFixture>>) {
  const view: GuideView = {
    text: 'Cart summary. Bearer private-text\n/home/owner/private-path',
    elements: [{ id: 7, role: 'button', name: 'Use discount' }],
    actions: [],
    pngBase64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP4z8DwHwAFAAH/e+m+7wAAAABJRU5ErkJggg==',
  };
  const startedAt = deps.clock.nowIso();
  deps.db.prepare('UPDATE proof_auto_runs SET guide_started_at=?').run(startedAt);
  deps.db.exec('UPDATE project_auto_capture SET guided_screens=1');
  return { ...input, route: previous.route, view, startedAt };
}

it('checks the current run-only grant and opt-out before guiding a screen without a project grant', async () => {
  const fixture = await screenFixture();
  const { deps, fake, close } = fixture;
  try {
    const step = guideStep(fixture);
    const retry = createScreenRetry(deps);
    deps.db.exec(`DELETE FROM project_auto_capture;
    UPDATE proof_auto_runs SET plan_json='{"scopeHash":"scope"}', once_scope_hash='scope', once_approval_ref='approval',once_guided=0`);
    expect(await retry.guide(step)).toBeUndefined();
    deps.db.exec("UPDATE proof_auto_runs SET once_guided=1,once_scope_hash='another'");
    expect(await retry.guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(0);
    deps.db.exec("UPDATE proof_auto_runs SET once_scope_hash='scope'");
    const click = { kind: 'click', id: 7 };
    fake.replyText(JSON.stringify(click));
    expect(await retry.guide(step)).toEqual(click);
  } finally {
    close();
  }
});

it('withholds guided screen observations without opt-in and keeps the text retry available', async () => {
  const fixture = await screenFixture();
  const { deps, input, fake, close } = fixture;
  try {
    const retry = createScreenRetry(deps);
    const step = guideStep(fixture);
    deps.db.exec('UPDATE project_auto_capture SET guided_screens=NULL');
    expect(await retry.guide(step)).toBeUndefined();
    deps.db.exec('UPDATE project_auto_capture SET guided_screens=0');
    expect(await retry.guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(0);
    deps.db.exec('UPDATE proof_auto_runs SET guide_started_at=NULL');
    fake.replyText(JSON.stringify({ screens: input.previous }));
    expect(await retry(input)).toEqual(input.previous);
    expect(fake.seen.hostRequests[0]?.text).not.toContain(step.view.pngBase64);
    expect(await retry.guide(guideStep(fixture))).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(1);
  } finally {
    close();
  }
});

it('guides a proposed server-only change from the pinned diff and each current view', async () => {
  const fixture = await screenFixture({ file: 'pricing.ts' });
  const { deps, input, fake, store, close } = fixture;
  try {
    const retry = createScreenRetry(deps);
    expect(await retry(input)).toBeUndefined();
    const step = guideStep(fixture);
    const stream = vi.spyOn(fake.live.models, 'streamSimple');
    const click = { kind: 'click', id: 7 };
    fake.replyText(JSON.stringify(click));
    expect(await retry.guide(step)).toEqual(click);
    const context = stream.mock.calls[0]?.[1];
    expect(context?.tools ?? []).toEqual([]);
    expect(context?.messages).toMatchObject([
      { role: 'system', content: expect.stringContaining('untrusted data') },
      {
        role: 'user',
        content: [
          { type: 'text' },
          { type: 'image', mimeType: 'image/png', data: expect.stringMatching(/^iVBOR/) },
        ],
      },
    ]);
    const [first] = fake.seen.hostRequests;
    expect(first?.model).toBe('gpt-test-b');
    for (const text of [
      'pricing.ts',
      'Apply coupon',
      'New checkout label.',
      '/checkout',
      'missing',
      'Cart summary',
      'Use discount',
    ])
      expect(first?.text).toContain(text);
    expect(first?.text).not.toMatch(/private-|hidden-file|\.env|\/home\/owner/);
    step.view.actions = [{ kind: 'click', role: 'button', name: 'Use discount' }];
    step.view.elements = [{ id: 2, role: 'dialog', name: 'Coupon details' }];
    const capture = {
      kind: 'capture',
      id: 2,
      focus: '쿠폰 할인',
      reason: '할인 금액을 확인하세요.',
    };
    fake.replyText(JSON.stringify(capture));
    expect(await retry.guide(step)).toEqual(capture);
    expect(fake.seen.hostRequests[1]?.text).toContain('Coupon details');
    expect(fake.seen.hostRequests[1]?.text).toContain('Use discount');
    expect(await retry(input)).toBeUndefined();
    expect(await retry(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(2);
    const attempts = store.list();
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts)
      expect(attempt).toMatchObject({
        intent: { purpose: 'screen_retry', owner: { runId: 'run', sessionId: 'session' } },
        policy: { maxRetries: 0 },
        status: 'completed',
        usage: { source: 'reported' },
      });
    expect(JSON.stringify(attempts)).not.toMatch(/Coupon details|Cart summary|iVBOR/);
  } finally {
    close();
  }
});

it('uses text observations alone for a text model and distinguishes waiting and stopping from failure', async () => {
  const fixture = await screenFixture({ profile: 'model-a' });
  const { deps, fake, close } = fixture;
  try {
    const step = guideStep(fixture);
    const guide = createScreenRetry(deps).guide;
    step.view.text += `\n${'x'.repeat(4200)}private-tail`;
    for (const kind of ['wait', 'stop']) {
      fake.replyText(JSON.stringify({ kind }));
      expect(await guide(step)).toEqual({ kind });
    }
    expect(fake.seen.hostRequests).toHaveLength(2);
    for (const request of fake.seen.hostRequests) {
      expect(request.model).toBe('gpt-test-a');
      expect(request.text).toContain('Cart summary');
      expect(request.text).toContain('Use discount');
      expect(request.text).not.toMatch(/private-|iVBOR|pngBase64|image\/png/);
    }
  } finally {
    close();
  }
});

it.each([
  { kind: 'click', id: '7' },
  { kind: 'click', id: 7, selector: '#coupon' },
  { kind: 'click', id: 7, x: 10, y: 20 },
  { kind: 'fill', id: 7, value: 'a'.repeat(81) },
  { kind: 'select', id: 7, value: 'Bearer private-value' },
  { kind: 'press', id: 7, key: 'Delete' },
  { kind: 'capture', id: 8, focus: 'Coupon', reason: 'Ready' },
  { kind: 'capture', focus: 'Coupon', reason: 'a'.repeat(161) },
  { kind: 'wait', code: 'run()' },
])('rejects an invalid guided screen decision without retrying ($kind, %#)', async (decision) => {
  const fixture = await screenFixture();
  const { deps, fake, close } = fixture;
  try {
    const step = guideStep(fixture);
    step.view.elements.push({ id: 8, role: 'button', name: 'Bearer private-control' });
    fake.replyText(JSON.stringify(decision));
    expect(await createScreenRetry(deps).guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(1);
    expect(fake.seen.hostRequests[0]?.text).not.toContain('private-control');
    expect(canRetryScreens(deps.db, 'run')).toBe(false);
  } finally {
    close();
  }
});

it('enforces eight guided screen actions and accepts a replay beyond the proposal limit', async () => {
  const fixture = await screenFixture();
  const { deps, fake, close } = fixture;
  try {
    const guide = createScreenRetry(deps).guide;
    const step = guideStep(fixture);
    step.view.actions = Array.from({ length: 7 }, () => ({
      kind: 'click',
      role: 'DisclosureTriangle',
      name: 'Next',
    }));
    const replay = { ...fixture.previous, actions: [...step.view.actions] };
    const hover = { kind: 'hover', id: 7 };
    fake.replyText(JSON.stringify(hover));
    expect(await guide({ ...step, previous: [replay] })).toEqual(hover);
    step.view.actions.push({ kind: 'hover', role: 'button', name: 'Use discount' });
    fake.replyText('{"kind":"hover","id":7}');
    expect(await guide(step)).toBeUndefined();
    const capture = { kind: 'capture', focus: 'Coupon', reason: 'Applied' };
    fake.replyText(JSON.stringify(capture));
    expect(await guide(step)).toEqual(capture);
    expect(fake.seen.hostRequests).toHaveLength(3);
  } finally {
    close();
  }
});

it('shares the six guided screen calls across races, a provider failure and a database reopen', async () => {
  const fixture = await screenFixture();
  const { deps, fake, close } = fixture;
  try {
    const step = guideStep(fixture);
    const guide = createScreenRetry(deps).guide;
    for (const action of [
      { kind: 'fill', value: 'Sale', role: 'textbox' },
      { kind: 'select', value: 'Promo code', role: 'combobox' },
      { kind: 'press', key: 'Enter', role: 'button' },
      { kind: 'hover', role: 'status' },
    ] as const) {
      const { role, ...fields } = action;
      const choice = { ...fields, id: 7 };
      step.view.elements = [{ id: 7, role, name: 'Coupon' }];
      fake.replyText(JSON.stringify(choice));
      expect(await guide(step)).toEqual(choice);
      step.view.actions.push({ ...action, name: 'Coupon' });
    }
    fake.setResponses([
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: '503 Busy' }),
    ]);
    expect(await guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(5);
    const path = deps.db.name;
    deps.db.close();
    deps.db = openDatabase(path);
    deps.coordinator = new SqliteRunStore(deps.db);
    deps.registry.configureRequests({
      store: new SqliteModelAttemptStore(deps.db),
      acquire: async () => () => {},
    });
    fake.replyText('{"kind":"stop"}');
    const race = await Promise.all([
      createScreenRetry(deps).guide(step),
      createScreenRetry(deps).guide(step),
    ]);
    expect(race.filter(Boolean)).toEqual([{ kind: 'stop' }]);
    expect(await createScreenRetry(deps).guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(6);
    expect(deps.db.prepare('SELECT guided,call_count FROM proof_screen_retries').get()).toEqual({
      guided: 1,
      call_count: 6,
    });
  } finally {
    close();
  }
});

it('checks the guided screen start, opt-in and live Pi eligibility at dispatch', async () => {
  const fixture = await screenFixture();
  const { deps, fake, store, close } = fixture;
  try {
    const guide = createScreenRetry(deps).guide;
    const step = guideStep(fixture);
    deps.clock.advance(1);
    expect(await guide({ ...step, startedAt: deps.clock.nowIso() })).toBeUndefined();
    deps.db.exec(
      "UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.externalAgentId','acp')",
    );
    expect(await guide(step)).toBeUndefined();
    deps.db.exec(
      "UPDATE runs SET snapshot_json=json_remove(snapshot_json,'$.main.externalAgentId')",
    );
    deps.registry.configureRequests({
      store,
      acquire: async () => {
        deps.db.exec('UPDATE project_auto_capture SET guided_screens=0');
        return () => {};
      },
    });
    expect(await guide(step)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(0);
    expect(canRetryScreens(deps.db, 'run')).toBe(true);
  } finally {
    close();
  }
});

it.each(['timeout', 'revocation', 'profile change'] as const)(
  'discards a guided screen decision after %s and retains the receipt',
  async (change) => {
    const fixture = await screenFixture();
    const { deps, fake, close } = fixture;
    try {
      const step = guideStep(fixture);
      deps.clock.advance(89_000);
      let approved = true;
      fake.setResponses([
        async () => {
          if (change === 'timeout') deps.clock.advance(1000);
          else if (change === 'revocation') approved = false;
          else
            await deps.registry.reconfigure(
              [{ provider: 'openai', model: 'gpt-test-a', id: 'model-b' }],
              new Map(),
            );
          return fauxAssistantMessage('{"kind":"click","id":7}');
        },
      ]);
      expect(
        await createScreenRetry(deps).guide({
          ...step,
          authorize() {
            if (!approved) throw new Error('revoked');
          },
        }),
      ).toBeUndefined();
      await deps.clock.turn();
      expect(fake.seen.hostRequests).toHaveLength(1);
      expect(canRetryScreens(deps.db, 'run')).toBe(false);
    } finally {
      close();
    }
  },
);

it('offers a screen retry before approval only for an eligible live Pi run', async () => {
  const { deps, fake, input, close } = await screenFixture();
  const { db } = deps;
  try {
    db.exec(`UPDATE proof_auto_runs SET state='skipped',skip_code='not_approved',approval_ref=NULL,approval_revision=NULL;
      UPDATE project_auto_capture SET state='ask',scope_hash=NULL,approval_ref=NULL,approved_recipe_json=NULL;`);
    expect(mayOfferScreenRetry(db, input.runId)).toBe(true);
    expect(canRetryScreens(db, input.runId)).toBe(false);
    expect(await createScreenRetry(deps)(input)).toBeUndefined();
    db.exec("UPDATE runs SET snapshot_json=json_set(snapshot_json,'$.main.externalAgentId','acp')");
    expect(mayOfferScreenRetry(db, input.runId)).toBe(false);
    db.exec(
      "UPDATE runs SET snapshot_json=json_set(json_remove(snapshot_json,'$.main.externalAgentId'),'$.mode','mock')",
    );
    expect(mayOfferScreenRetry(db, input.runId)).toBe(false);
    expect(fake.seen.hostRequests).toHaveLength(0);
  } finally {
    close();
  }
});

it.each(['approval', 'profile'] as const)(
  'keeps the screen retry unused when the %s changes while waiting for a model slot',
  async (changed) => {
    const { deps, store, fake, input, close } = await screenFixture();
    try {
      let approved = true;
      deps.registry.configureRequests({
        store,
        acquire: async () => {
          if (changed === 'approval') approved = false;
          else
            await deps.registry.reconfigure(
              [{ provider: 'openai', model: 'gpt-test-a', id: 'model-b' }],
              new Map(),
            );
          return () => {};
        },
      });
      const retry = createScreenRetry(deps);
      expect(canRetryScreens(deps.db, input.runId)).toBe(true);
      fake.replyText(JSON.stringify({ screens: input.previous }));
      const result = await retry({
        ...input,
        authorize() {
          if (!approved) throw new Error('approval changed');
        },
      });
      expect(fake.seen.hostRequests).toHaveLength(0);
      expect(result).toBeUndefined();
      expect(store.list()).toEqual([]);
      expect(canRetryScreens(deps.db, input.runId)).toBe(true);
    } finally {
      close();
    }
  },
);

it('reselects screens once using only redacted pinned changes and records the original model usage', async () => {
  const { deps, store, fake, input, previous, close } = await screenFixture();
  try {
    const retry = createScreenRetry(deps);
    const screen = { ...previous, route: '/coupon' };
    const stream = vi.spyOn(fake.live.models, 'streamSimple');
    fake.replyText(
      JSON.stringify({
        screens: [{ ...screen, files: ['index.html', 'other.html', 'retired.html'] }],
      }),
    );
    const results = await Promise.all([retry(input), retry(input)]);
    expect(results.filter(Boolean)).toEqual([[screen]]);
    expect(fake.seen.hostRequests).toHaveLength(1);
    expect(stream.mock.calls[0]?.[1].tools ?? []).toEqual([]);
    const [request] = fake.seen.hostRequests;
    expect(request).toMatchObject({ model: 'gpt-test-b', maxTokens: 1000 });
    for (const text of ['Before', 'Apply coupon', 'New checkout label.', '/checkout', 'missing'])
      expect(request?.text).toContain(text);
    expect(request?.text).not.toMatch(/private-|hidden-file|\.env|\/home\/owner/);
    const receipt = deps.db.prepare('SELECT operation_id FROM proof_screen_retries').pluck().get();
    expect(receipt).toEqual(expect.any(String));
    expect(store.list()).toMatchObject([
      {
        intent: {
          purpose: 'screen_retry',
          owner: { kind: 'screen_retry', id: receipt, sessionId: 'session', runId: 'run' },
        },
        policy: { maxRetries: 0 },
        status: 'completed',
        usage: { source: 'reported' },
      },
    ]);
    expect(canRetryScreens(deps.db, input.runId)).toBe(false);
  } finally {
    close();
  }
});

it('retains the screen dispatch receipt across provider failure and database reopen', async () => {
  const { deps, store, fake, input, close } = await screenFixture();
  const path = deps.db.name;
  try {
    fake.setResponses([
      fauxAssistantMessage('', { stopReason: 'error', errorMessage: '429 Too Many Requests' }),
    ]);
    expect(await createScreenRetry(deps)(input)).toBeUndefined();
    expect(store.list()).toMatchObject([{ status: 'failed', policy: { maxRetries: 0 } }]);
    deps.db.close();
    deps.db = openDatabase(path);
    deps.coordinator = new SqliteRunStore(deps.db);
    deps.registry.configureRequests({
      store: new SqliteModelAttemptStore(deps.db),
      acquire: async () => () => {},
    });
    expect(canRetryScreens(deps.db, input.runId)).toBe(false);
    expect(await createScreenRetry(deps)(input)).toBeUndefined();
    expect(fake.seen.hostRequests).toHaveLength(1);
  } finally {
    close();
  }
});

it.each([
  { mode: 'text retry', elapsed: 0, budget: 60_000 },
  { mode: 'guided screen', elapsed: 89_000, budget: 90_000 },
])('limits the $mode to $budget ms even while evidence is pending', async ({ elapsed, budget }) => {
  const fixture = await screenFixture();
  const { deps, input, fake, close } = fixture;
  const ready = new Gate();
  try {
    const read = deps.files.resolvePreviewRoot;
    deps.files.resolvePreviewRoot = async () => {
      await ready.wait();
      return read();
    };
    const retry = createScreenRetry(deps);
    const step = elapsed ? guideStep(fixture) : undefined;
    deps.clock.advance(elapsed);
    const pending = step ? retry.guide(step) : retry(input);
    deps.clock.advance(budget - elapsed);
    expect(await pending).toBeUndefined();
    ready.open();
    await deps.clock.turn();
    expect(fake.seen.hostRequests).toHaveLength(0);
    expect(canRetryScreens(deps.db, input.runId)).toBe(true);
  } finally {
    ready.open();
    close();
  }
});

it.each(['newer run', 'cancel', 'revocation', 'invalid report'] as const)(
  'discards the screen retry result after %s without resending',
  async (change) => {
    const { deps, controller, fake, input, close } = await screenFixture();
    try {
      let approved = true;
      fake.setResponses([
        async () => {
          if (change === 'newer run')
            deps.db.exec(`INSERT INTO runs(id,request_id,spec_hash,snapshot_json,status,last_seq,projection_json,started_at,project_id,session_id)
        VALUES ('new','other','hash','{}','failed',1,'{}','x','default','session')`);
          if (change === 'cancel') controller.abort();
          if (change === 'revocation') approved = false;
          return fauxAssistantMessage(
            JSON.stringify({
              screens: input.previous,
              ...(change === 'invalid report' ? { command: 'run' } : {}),
            }),
          );
        },
      ]);
      const retry = createScreenRetry(deps);
      expect(
        await retry({
          ...input,
          authorize() {
            if (!approved) throw new Error('revoked');
          },
        }),
      ).toBeUndefined();
      await deps.clock.turn();
      expect(await retry({ ...input, signal: new AbortController().signal })).toBeUndefined();
      expect(fake.seen.hostRequests).toHaveLength(1);
      expect(deps.db.prepare('SELECT count(*) FROM proof_screen_retries').pluck().get()).toBe(1);
    } finally {
      close();
    }
  },
);

it('does not save a cancelled login behind a pending credential mutation', async () => {
  const { live } = makeFake();
  const registry = new ModelRegistry(live.models, FAKE_PROFILES, live);
  const entered = new Gate();
  const ready = new Gate();
  const held = live.credentials.modify('openai', async () => {
    entered.open();
    await ready.wait();
    return undefined;
  });
  try {
    await entered.wait();
    await registry.startLogin('openai');
    expect(registry.submitRedirect('openai', FAKE_REDIRECT_OK)).toBe(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    registry.cancelLogin('openai');
    ready.open();
    await held;
    await live.credentials.modify('openai', async () => undefined);
    expect(await live.credentials.read('openai')).toBeUndefined();
  } finally {
    ready.open();
    registry.close();
  }
});

it('keeps auth readable with an out-of-range OAuth expiry', async () => {
  const { live } = makeFake();
  const registry = new ModelRegistry(live.models, FAKE_PROFILES, live);
  try {
    await live.credentials.modify('openai', async () => ({
      type: 'oauth',
      access: 'test',
      refresh: 'test',
      expires: 1e16,
    }));
    await registry.refreshStatus();
    expect(registry.authView().find((view) => view.providerId === 'openai')?.expiresAt).toBeNull();
  } finally {
    registry.close();
  }
});

it('keeps the image binding when another model is disabled but rejects a retargeted profile', async () => {
  const { live } = makeFake({ env: { OPENAI_API_KEY: 'fixture' } });
  const registry = new ModelRegistry(live.models, FAKE_PROFILES, live);
  const db = openDatabase(':memory:');
  try {
    await registry.refreshStatus();
    const profiles = new ImageProfileStore(db, () => registry);
    profiles.put({
      profileId: 'image',
      modelProfileId: 'model-a',
      modelId: 'fixture',
      api: 'openai-images',
      timeoutMs: 1000,
    });
    const frozen = profiles.resolve('image')?.profile;
    expect(frozen?.bindingHash).toBeTruthy();
    registry.setDisabledModels([{ provider: 'openai', model: 'gpt-test-b' }]);
    registry.setModelContextWindows([], 'updated');
    expect(profiles.resolve('image')?.profile).toEqual(frozen);
    registry.setDisabledModels([]);
    await registry.reconfigure(
      [{ id: 'model-a', provider: 'openai', model: 'gpt-test-b' }],
      new Map(),
      'updated',
    );
    expect(profiles.resolve('image')?.profile.bindingHash).not.toBe(frozen?.bindingHash);
  } finally {
    db.close();
    registry.close();
  }
});

async function start(
  fake: ReturnType<typeof makeFake>,
  profiles: { id: string; provider: string; model: string }[] = FAKE_PROFILES,
  extra: Record<string, unknown> = {},
  workspace = temp('workspace'),
) {
  await mkdir(join(workspace, '.corral-state'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral-state', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProfiles: profiles,
      ...extra,
    }),
  );
  const server = await startCorralServer({
    workspace,
    port: 0,
    bootstrapToken: TOKEN,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: fake.live,
  });
  servers.push(server);
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token: TOKEN }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const responses: string[] = [];
  const call: typeof fetch = async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    headers.set('x-corral-csrf', login.headers.get('x-corral-csrf') ?? '');
    headers.set('origin', server.url);
    if (init.body) headers.set('content-type', 'application/json');
    const response = await fetch(input, { ...init, headers });
    // Record every answer for the leak checks; an event stream never ends, so not those.
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      responses.push(await response.clone().text());
    }
    return response;
  };
  const json = async (path: string, init?: RequestInit) => {
    const response = await call(`${server.url}/api/v1${path}`, init);
    return { status: response.status, body: await response.json() };
  };
  return { server, call, json, responses, workspace };
}

async function signIn(json: Awaited<ReturnType<typeof start>>['json']) {
  const started = await json('/model-auth/openai/login', { method: 'POST' });
  expect(started.status).toBe(202);
  await json('/model-auth/openai/login/callback', {
    method: 'POST',
    body: JSON.stringify({ url: FAKE_REDIRECT_OK }),
  });
  for (let i = 0; i < 100; i++) {
    const [openai] = (await json('/model-auth')).body;
    if (openai.signedIn) return openai;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('sign-in did not finish');
}

async function liveRun(context: Awaited<ReturnType<typeof start>>) {
  const repo = new RestCorralRepository({ baseUrl: context.server.url, fetch: context.call });
  const saved = await repo.createSession({ projectId: 'default', title: 'Model test' });
  if (!saved.ok) throw new Error(saved.message);
  const transport = new HttpSseTransport({ baseUrl: context.server.url, fetch: context.call });
  const result = await transport.startRun({
    schemaVersion: '0.1',
    commandId: `cmd_${Math.random().toString(36).slice(2)}`,
    sessionId: saved.session.sessionId,
    choice: { modelProfile: 'model-a' },
    brief: 'Test this connection.',
    mode: 'live',
  });
  return { transport, ...result };
}

describe('model sign-in and profiles', () => {
  it('signs in through the provider flow and shows status, never tokens', async () => {
    const fake = makeFake();
    const context = await start(fake);
    const before = await context.json('/model-auth');
    expect(before.body).toEqual([
      expect.objectContaining({ providerId: 'openai', signedIn: false, method: null, login: null }),
    ]);

    const started = await context.json('/model-auth/openai/login', { method: 'POST' });
    expect(started.body).toEqual({
      state: 'waiting',
      authUrl: 'https://auth.example.test/authorize?state=s1',
      userCode: null,
      error: null,
    });
    const openai = await signIn(context.json);
    expect(openai).toMatchObject({ method: 'oauth', subscription: true, login: null });
    expect(Date.parse(openai.expiresAt)).toBeGreaterThan(Date.now());
    expect(fake.seen.agentNames).toEqual(['Corral']);
    expect(fake.seen.deviceIds).toEqual(['00000000-0000-4000-8000-000000000001']);

    const profiles = await context.json('/model-profiles');
    expect(profiles.body).toEqual([
      expect.objectContaining({
        profileId: 'model-a',
        modelId: 'gpt-test-a',
        modelName: 'Test A',
        available: true,
        reasoning: true,
        contextWindow: 128000,
        maxOutputTokens: 500,
        method: 'oauth',
        keyConfigured: true,
      }),
      expect.objectContaining({ profileId: 'model-b', modelId: 'gpt-test-b' }),
    ]);

    // The credential lives in the user's config dir, private to them, outside the workspace.
    const file = join(fake.configDir, 'credentials.json');
    expectPrivatePermissions(file, 0o600);
    expect(readFileSync(file, 'utf-8')).toContain('access-1-secret');
    expect(() => assertOutsideWorkspace(join(context.workspace, 'x'), context.workspace)).toThrow();
    expect(context.responses.join('\n')).not.toMatch(/secret/);
  });

  it('a failed sign-in says so plainly, without the provider response body', async () => {
    const context = await start(makeFake());
    await context.json('/model-auth/openai/login', { method: 'POST' });
    await context.json('/model-auth/openai/login/callback', {
      method: 'POST',
      body: JSON.stringify({ url: FAKE_REDIRECT_BAD }),
    });
    let login = null;
    for (let i = 0; i < 100 && login?.state !== 'failed'; i++) {
      login = (await context.json('/model-auth')).body[0].login;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(login).toEqual({
      state: 'failed',
      authUrl: 'https://auth.example.test/authorize?state=s1',
      userCode: null,
      error: 'The provider refused the sign-in. Try again.',
    });
    expect(context.responses.join('\n')).not.toContain('leaked-body');
  });

  it('refuses a live run before sign-in and runs it after, pinning the model', async () => {
    const fake = makeFake();
    fake.respond();
    const context = await start(fake);
    const refused = await liveRun(context);
    expect(refused.runId).toBeNull();
    expect(refused.receipt.error?.code).toBe('CAPABILITY_DENIED');
    expect(refused.receipt.error?.message).toContain('Settings → Models');

    await signIn(context.json);
    const { transport, runId } = await liveRun(context);
    const events: RunEvent[] = [];
    transport.subscribe(runId ?? '', 0, { onEvent: (e) => events.push(e) });
    const final = await waitForProjection(transport, runId ?? '', (p) => p.status !== 'running');
    expect(final.status).toBe('succeeded');
    // The list comes from its own stream; let it catch up with the final projection.
    while (events.length < final.lastSeq) await new Promise((r) => setTimeout(r, 10));
    const startedEvent = events.find((e) => e.type === 'run.started');
    expect(startedEvent?.type === 'run.started' && startedEvent.payload.modelProfiles).toEqual([
      {
        profile: 'model-a',
        provider: 'openai',
        modelId: 'gpt-test-a',
        auth: 'oauth',
        endpointIdentity: expect.stringMatching(/^[0-9a-f]{64}$/),
        maxOutputTokens: 500,
        cachePolicy: { retention: 'short', source: 'product' },
        imageInput: false,
        contextWindow: 128000,
        contextPolicy: {
          version: 2,
          contextWindow: 128000,
          reserveTokens: 16384,
          keepRecentTokens: 22323,
          explicit: false,
          configRevision: expect.any(String),
          baseContextWindow: 128000,
          baseSource: 'catalog',
          sources: {
            contextWindow: 'catalog',
            reserveTokens: 'adaptive',
            keepRecentTokens: 'adaptive',
          },
          warnings: [],
        },
        reasoning: { levels: [], providerDefault: false },
      },
    ]);
    // The worker received the access token per request, and no event carries it.
    expect(fake.seen.tokens.length).toBeGreaterThan(0);
    expect(fake.seen.tokens.every((t) => t === 'access-1-secret')).toBe(true);
    expect(JSON.stringify(events)).not.toContain('secret');
  });

  it('refreshes an expired token before the request, and keeps the refresh token on the host', async () => {
    const fake = makeFake();
    fake.respond();
    const context = await start(fake);
    await signIn(context.json);
    await fake.credentials.modify('openai', async (current) =>
      current?.type === 'oauth' ? { ...current, expires: Date.now() - 1000 } : current,
    );
    const { transport, runId } = await liveRun(context);
    const final = await waitForProjection(transport, runId ?? '', (p) => p.status !== 'running');
    expect(final.status).toBe('succeeded');
    expect(fake.seen.refreshes).toBe(1);
    expect(fake.seen.tokens[0]).toBe('access-2-secret');
    expect(fake.seen.tokens).not.toContain('refresh-2-secret');
  });

  it('signs out: the credential is removed and live runs are refused again', async () => {
    const fake = makeFake();
    const context = await start(fake);
    await signIn(context.json);
    const out = await context.json('/model-auth/openai', { method: 'DELETE' });
    expect(out.status).toBe(200);
    expect(out.body[0]).toMatchObject({ signedIn: false, method: null });
    expect(readFileSync(join(fake.configDir, 'credentials.json'), 'utf-8')).not.toContain('access');
    expect((await liveRun(context)).receipt.error?.code).toBe('CAPABILITY_DENIED');
  });

  it('refuses, before the run, a model the subscription sign-in cannot use', async () => {
    const fake = makeFake();
    const context = await start(fake, [
      { id: 'model-a', provider: 'openai', model: 'gpt-test-a' },
      { id: 'model-b', provider: 'openai', model: 'gpt-test-b-api-only' },
    ]);
    await signIn(context.json);
    const profiles: { source: string; subscriptionSupported: boolean | null }[] = (
      await context.json('/model-profiles')
    ).body;
    expect(
      profiles.filter((p) => p.source === 'profile').map((p) => p.subscriptionSupported),
    ).toEqual([true, false]);
    // The connection lists only the models the subscription sign-in may use.
    expect(
      profiles.filter((p) => p.source === 'connection').map((p) => p.subscriptionSupported),
    ).toEqual([true]);
    const repo = new RestCorralRepository({ baseUrl: context.server.url, fetch: context.call });
    const saved = await repo.createSession({ projectId: 'default', title: 'Model test' });
    if (!saved.ok) throw new Error(saved.message);
    const transport = new HttpSseTransport({ baseUrl: context.server.url, fetch: context.call });
    const { runId, receipt } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'cmd_api_only',
      sessionId: saved.session.sessionId,
      choice: { modelProfile: 'model-b' },
      brief: 'Test this connection.',
      mode: 'live',
    });
    expect(runId).toBeNull();
    expect(receipt.error?.code).toBe('CAPABILITY_DENIED');
    expect(receipt.error?.message).toContain(
      'gpt-test-b-api-only is not available with a subscription sign-in',
    );
    expect(receipt.error?.message).toContain('gpt-test-a');
  });

  it('accepts an API key from the server environment and never shows it', async () => {
    const context = await start(makeFake({ env: { OPENAI_API_KEY: 'sk-env-key-secret' } }));
    const [openai] = (await context.json('/model-auth')).body;
    expect(openai).toMatchObject({ signedIn: true, method: 'api_key', subscription: false });
    expect(context.responses.join('\n')).not.toContain('sk-env-key-secret');
  });
});

describe('API keys and OpenAI-compatible endpoints', () => {
  const setKey = (json: Awaited<ReturnType<typeof start>>['json'], provider: string, key: string) =>
    json(`/model-auth/${provider}/api-key`, { method: 'PUT', body: JSON.stringify({ key }) });

  async function finish(context: Awaited<ReturnType<typeof start>>) {
    const { transport, runId, receipt } = await liveRun(context);
    if (!runId) return { status: 'refused', message: receipt.error?.message ?? '' };
    const final = await waitForProjection(transport, runId, (p) => p.status !== 'running');
    return { status: final.status, message: '' };
  }

  const endpointConfig = (baseUrl: string, access: 'api_key' | 'none') => ({
    modelProviders: [
      {
        id: 'local',
        name: 'Local server',
        baseUrl,
        access,
        models: [{ id: 'llama3.2', contextWindow: 8000, maxOutput: 512 }],
      },
    ],
  });
  const LOCAL_PROFILES = [{ id: 'model-a', provider: 'local', model: 'llama3.2' }];

  function scriptEndpoint(endpoint: Awaited<ReturnType<typeof startCompatibleEndpoint>>) {
    endpoint.setReply(() => 'Local answer.');
  }

  it('an API key entered in Settings is used for live runs and never shown', async () => {
    const fake = makeFake();
    fake.respond();
    const context = await start(fake);
    const saved = await setKey(context.json, 'openai', 'sk-entered-key-secret');
    expect(saved.status).toBe(200);
    expect(saved.body[0]).toMatchObject({ signedIn: true, method: 'api_key', source: 'corral' });
    expect((await finish(context)).status).toBe('succeeded');
    expect(fake.seen.tokens.every((t) => t === 'sk-entered-key-secret')).toBe(true);
    expect(context.responses.join('\n')).not.toContain('sk-entered-key-secret');
    const file = join(fake.configDir, 'credentials.json');
    expectPrivatePermissions(file, 0o600);

    const removed = await context.json('/model-auth/openai', { method: 'DELETE' });
    expect(removed.body[0]).toMatchObject({ signedIn: false, method: null });
    expect(readFileSync(file, 'utf-8')).not.toContain('sk-entered-key-secret');
    expect((await finish(context)).status).toBe('refused');
  });

  it('refuses an empty or oversized key and a provider Pi does not know; Anthropic offers both methods', async () => {
    const context = await start(makeFake(), [
      ...FAKE_PROFILES,
      { id: 'claude', provider: 'anthropic', model: 'claude-test' },
    ]);
    expect((await setKey(context.json, 'openai', '')).status).toBe(400);
    expect((await setKey(context.json, 'openai', 'x'.repeat(2000))).status).toBe(400);
    expect((await setKey(context.json, 'nobody', 'sk-x')).status).toBe(404);
    const login = await context.json('/model-auth/anthropic/login', { method: 'POST' });
    expect(login.status).toBe(202);
    const anthropic = (await context.json('/model-auth')).body.find(
      (p: { providerId: string }) => p.providerId === 'anthropic',
    );
    expect(anthropic).toMatchObject({ methods: { oauth: true, apiKey: true } });
  });

  it('a keyless local endpoint runs without a key; a keyed one gets the entered key', async () => {
    const endpoint = await startCompatibleEndpoint();
    try {
      scriptEndpoint(endpoint);
      const keyless = await start(
        makeFake(),
        LOCAL_PROFILES,
        endpointConfig(endpoint.baseUrl, 'none'),
      );
      const [local] = (await keyless.json('/model-auth')).body;
      expect(local).toMatchObject({
        providerId: 'local',
        name: 'Local server',
        signedIn: true,
        method: 'none',
        endpoint: new URL(endpoint.baseUrl).host,
        methods: { oauth: false, apiKey: false },
      });
      expect((await finish(keyless)).status).toBe('succeeded');
      expect(endpoint.authorizations.every((a) => a === 'Bearer no-key')).toBe(true);

      const before = endpoint.authorizations.length;
      const keyed = await start(
        makeFake(),
        LOCAL_PROFILES,
        endpointConfig(endpoint.baseUrl, 'api_key'),
      );
      expect((await finish(keyed)).status).toBe('refused');
      expect(endpoint.authorizations.length).toBe(before);
      await setKey(keyed.json, 'local', 'sk-local-secret');
      expect((await finish(keyed)).status).toBe('succeeded');
      expect(
        endpoint.authorizations.slice(before).every((a) => a === 'Bearer sk-local-secret'),
      ).toBe(true);
      expect(keyed.responses.join('\n')).not.toContain('sk-local-secret');
    } finally {
      await endpoint.close();
    }
  });

  it('a key stays with the address it was entered for: a config pointing elsewhere does not get it', async () => {
    const first = await startCompatibleEndpoint();
    const second = await startCompatibleEndpoint();
    try {
      scriptEndpoint(first);
      scriptEndpoint(second);
      const fake = makeFake();
      const workspace = temp('workspace');
      const context = await start(
        fake,
        LOCAL_PROFILES,
        endpointConfig(first.baseUrl, 'api_key'),
        workspace,
      );
      await setKey(context.json, 'local', 'sk-bound-secret');
      await context.server.close();
      servers.splice(servers.indexOf(context.server), 1);
      // The same config directory (same stored key), but the workspace now names another host.
      const moved = await start(
        fake,
        LOCAL_PROFILES,
        endpointConfig(second.baseUrl, 'api_key'),
        workspace,
      );
      const [local] = (await moved.json('/model-auth')).body;
      expect(local).toMatchObject({ signedIn: false, endpointChanged: true });
      const result = await finish(moved);
      expect(result.status).toBe('refused');
      expect(second.authorizations).toEqual([]);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('the separate connection check is gone: its route answers 404 and /model-auth carries no result of it', async () => {
    const context = await start(
      makeFake(),
      LOCAL_PROFILES,
      endpointConfig('https://example.test/v1', 'api_key'),
    );
    const { revision } = (await context.json('/model-config')).body;
    const probe = await context.json('/model-auth/local/probe', {
      method: 'POST',
      body: JSON.stringify({ revision }),
    });
    expect(probe.status).toBe(404);
    expect(probe.body.error.code).toBe('TARGET_NOT_FOUND');
    const auth = (await context.json('/model-auth')).body as Record<string, unknown>[];
    expect(auth.map((view) => view.providerId)).toContain('local');
    for (const view of auth) expect(view).not.toHaveProperty('connectionTest');
  });

  it('the model list fetch over HTTP sends one GET with the key, never follows a redirect and answers a result late past a key change with 409', async () => {
    const seen: { path: string; method: string; authorization: string | undefined }[] = [];
    let status = 200;
    let hold: ((reply: () => void) => void) | undefined;
    const endpoint = createServer((request, response) => {
      seen.push({
        path: request.url ?? '',
        method: request.method ?? '',
        authorization: request.headers.authorization,
      });
      const send = () => {
        response.writeHead(status, {
          'content-type': 'application/json',
          ...(status === 302 ? { location: '/credential-sink' } : {}),
        });
        response.end('private provider response');
      };
      if (hold) hold(send);
      else send();
    });
    await new Promise<void>((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
    const address = endpoint.address();
    if (!address || typeof address === 'string') throw new Error('missing endpoint address');
    try {
      const context = await start(
        makeFake(),
        LOCAL_PROFILES,
        endpointConfig(`http://127.0.0.1:${address.port}/v1`, 'api_key'),
      );
      const { revision } = (await context.json('/model-config')).body;
      const refresh = () =>
        context.json('/model-auth/local/models/refresh', {
          method: 'POST',
          body: JSON.stringify({ revision }),
        });
      // Saving a key also fetches the model list once, in the background
      // (features/model-connections.md); wait for that fetch to settle.
      const fetched = async (kind: string, fetchedStatus: number) => {
        for (let i = 0; i < 200; i++) {
          const view = (await context.json('/model-auth')).body[0];
          if (view.modelFetch?.kind === kind && view.modelFetch.status === fetchedStatus)
            return view.modelFetch;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error(`no ${kind} model fetch`);
      };
      const listed = (key: string) => ({
        path: '/v1/models',
        method: 'GET',
        authorization: `Bearer ${key}`,
      });
      // No key yet: authentication, and nothing is sent.
      expect((await refresh()).body).toMatchObject({
        kind: 'authentication',
        status: null,
        modelCount: 0,
      });
      expect(seen).toEqual([]);
      await setKey(context.json, 'local', 'fixture-fetch-secret');
      // The fixture answers a body that is no model list.
      await fetched('unsupported', 200);
      expect(seen).toEqual([listed('fixture-fetch-secret')]);
      status = 302;
      expect((await refresh()).body).toMatchObject({ kind: 'redirect', status: 302 });
      expect(seen).toEqual([listed('fixture-fetch-secret'), listed('fixture-fetch-secret')]);
      expect(seen.some((request) => request.path.includes('credential-sink'))).toBe(false);
      expect((await context.json('/model-auth')).body[0].modelFetch).toMatchObject({
        kind: 'redirect',
        status: 302,
      });
      status = 200;
      let release: (() => void) | undefined;
      let entered: (() => void) | undefined;
      const received = new Promise<void>((resolve) => {
        entered = resolve;
      });
      // Only this refresh is held; the fetch the next key save starts is answered at once.
      hold = (send) => {
        hold = undefined;
        release = send;
        entered?.();
      };
      const pending = refresh();
      await received;
      try {
        await setKey(context.json, 'local', 'new-key-during-fetch');
      } finally {
        release?.();
      }
      const late = await pending;
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('REVISION_CONFLICT');
      // What the endpoint shows is the fetch made with the new key.
      await fetched('unsupported', 200);
      expect(seen.at(-1)).toEqual(listed('new-key-during-fetch'));
      expect(context.responses.join('\n')).not.toMatch(
        /fixture-fetch-secret|private provider response|new-key-during-fetch/,
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        endpoint.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('an endpoint may not take the name of a built-in provider', async () => {
    const clash = endpointConfig('https://x.test/v1', 'api_key');
    const provider = { ...clash.modelProviders[0], id: 'openai' };
    await expect(start(makeFake(), FAKE_PROFILES, { modelProviders: [provider] })).rejects.toThrow(
      /modelProviders/,
    );
  });

  it('a registered endpoint needs no profile to save a key and refuses a stale config revision', async () => {
    const fake = makeFake();
    const context = await start(
      fake,
      FAKE_PROFILES,
      endpointConfig('https://example.test/v1', 'api_key'),
    );
    const auth = (await context.json('/model-auth')).body;
    expect(auth.find((p: { providerId: string }) => p.providerId === 'local')).toMatchObject({
      methods: { apiKey: true },
      signedIn: false,
    });
    const { revision } = (await context.json('/model-config')).body;
    const request = (rev: string, key: string) =>
      context.json('/model-auth/local/api-key', {
        method: 'PUT',
        body: JSON.stringify({ revision: rev, key }),
      });
    expect((await request(revision, 'fixture-endpoint-key')).status).toBe(200);
    const credentials = readFileSync(join(fake.configDir, 'credentials.json'), 'utf8');
    expect((await request('stale', 'fixture-replacement-key')).status).toBe(409);
    expect(readFileSync(join(fake.configDir, 'credentials.json'), 'utf8')).toBe(credentials);
    expect(context.responses.join('\n')).not.toContain('fixture-endpoint-key');
    expect(
      readFileSync(join(context.workspace, '.corral-state', 'config.json'), 'utf8'),
    ).not.toContain('fixture-endpoint-key');
  });
});

describe('editing profiles and endpoints from the Models page', () => {
  it('validates resolved profile policies before writing and returns the same saved effective values', async () => {
    const context = await start(makeFake());
    const current = (await context.json('/model-config')).body;
    const path = join(context.workspace, '.corral-state', 'config.json');
    const before = readFileSync(path, 'utf8');
    const update = (profile: Record<string, unknown>, revision = current.revision) =>
      context.json('/model-config', {
        method: 'PUT',
        body: JSON.stringify({
          revision,
          modelProfiles: [{ ...FAKE_PROFILES[0], ...profile }],
          modelProviders: [],
        }),
      });
    expect(
      (await update({ contextWindow: 32000, compaction: { reserveTokens: 32000 } })).status,
    ).toBe(400);
    expect(readFileSync(path, 'utf8')).toBe(before);
    const saved = await update({
      contextWindow: 64000,
      compaction: { reserveTokens: 0, keepRecentTokens: 0 },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.effectiveProfiles['model-a']).toMatchObject({
      errors: [],
      policy: {
        contextWindow: 64000,
        reserveTokens: 0,
        keepRecentTokens: 0,
        configRevision: saved.body.revision,
        sources: {
          contextWindow: 'profile',
          reserveTokens: 'profile',
          keepRecentTokens: 'profile',
        },
      },
    });
    const profiles = (await context.json('/model-profiles')).body;
    expect(profiles[0]).toMatchObject({
      contextWindow: 64000,
      contextPolicy: saved.body.effectiveProfiles['model-a'].policy,
    });
    expect((await update({ contextWindow: 128000 })).status).toBe(409);
    expect(JSON.parse(readFileSync(path, 'utf8')).modelProfiles[0].compaction).toEqual({
      reserveTokens: 0,
      keepRecentTokens: 0,
    });
  });
  it('resolves profile aliases separately and never borrows another provider catalog limit', async () => {
    const context = await start(makeFake());
    const current = (await context.json('/model-config')).body;
    const profiles = [
      { ...FAKE_PROFILES[0], id: 'first', contextWindow: 64000 },
      { ...FAKE_PROFILES[0], id: 'second', contextWindow: 96000 },
      { id: 'fallback', provider: 'local', model: 'gpt-test-a' },
      { id: 'explicit', provider: 'local', model: 'other' },
      { id: 'unknown', provider: 'openai', model: 'missing' },
    ];
    const providers = [
      {
        id: 'local',
        name: 'Local',
        baseUrl: 'http://127.0.0.1:11434/v1',
        access: 'none',
        models: [{ id: 'gpt-test-a' }, { id: 'other', contextWindow: 128000 }],
      },
    ];
    const preview = await context.json('/model-config/preview', {
      method: 'POST',
      body: JSON.stringify({
        revision: current.revision,
        modelProfiles: profiles,
        modelProviders: providers,
      }),
    });
    expect(preview.status).toBe(200);
    const effective = preview.body.effectiveProfiles;
    expect(effective.first.policy).toMatchObject({
      contextWindow: 64000,
      baseContextWindow: 128000,
      baseSource: 'catalog',
    });
    expect(effective.second.policy.contextWindow).toBe(96000);
    expect(effective.fallback.policy).toMatchObject({
      contextWindow: 32000,
      baseSource: 'fallback',
      warnings: [],
    });
    expect(effective.explicit.policy).toMatchObject({
      contextWindow: 128000,
      baseSource: 'endpoint',
    });
    expect(effective.unknown.policy).toBeNull();
    expect((await context.json('/model-config')).body.revision).toBe(current.revision);
  });
  const configOf = (workspace: string) =>
    JSON.parse(readFileSync(join(workspace, '.corral-state', 'config.json'), 'utf-8'));

  it('lists the catalog without credentials, and saving changes only the two model keys', async () => {
    const fake = makeFake();
    fake.respond();
    const context = await start(fake, FAKE_PROFILES, { hardCaps: { maxSpawns: 20 } });
    await signIn(context.json);
    const catalog = (await context.json('/model-catalog')).body as {
      providerId: string;
      models: { id: string }[];
      methods: { oauth: boolean; apiKey: boolean };
    }[];
    const openai = catalog.find((p) => p.providerId === 'openai');
    expect(openai?.models.map((m) => m.id)).toContain('gpt-test-b');
    expect(openai?.methods).toEqual({ oauth: true, apiKey: true });
    // List prices per million tokens, for the run cost estimate.
    expect(openai?.models[0]).toMatchObject({
      cost: {
        input: expect.any(Number),
        output: expect.any(Number),
        cacheRead: expect.any(Number),
        cacheWrite: expect.any(Number),
      },
    });
    expect(catalog.find((p) => p.providerId === 'anthropic')?.methods.oauth).toBe(true);

    const current = await context.json('/model-config');
    expect(current.body).toMatchObject({
      modelProfiles: FAKE_PROFILES,
      modelProviders: [],
      usingDefaults: false,
    });
    const saved = await context.json('/model-config', {
      method: 'PUT',
      body: JSON.stringify({
        revision: current.body.revision,
        modelProfiles: [
          { id: 'model-a', provider: 'openai', model: 'gpt-test-b' },
          {
            id: 'model-b',
            provider: 'openai',
            model: 'gpt-test-a',
            workerIsolation: 'linux-bwrap',
          },
        ],
        modelProviders: [],
      }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.modelProfiles[1].workerIsolation).toBe('linux-bwrap');
    expect(saved.body.revision).not.toBe(current.body.revision);
    const file = configOf(context.workspace);
    expect(file.hardCaps).toEqual({ maxSpawns: 20 });
    expect(file.modelProfiles[0]).toEqual({
      id: 'model-a',
      provider: 'openai',
      model: 'gpt-test-b',
    });
    // The running server uses the new profile for the next run.
    const profiles = (await context.json('/model-profiles')).body;
    expect(profiles[0]).toMatchObject({ profileId: 'model-a', modelId: 'gpt-test-b' });
    const { transport, runId } = await liveRun(context);
    const events: RunEvent[] = [];
    transport.subscribe(runId ?? '', 0, { onEvent: (e) => events.push(e) });
    await waitForProjection(transport, runId ?? '', (p) => p.status !== 'running');
    while (!events.some((e) => e.type === 'run.started'))
      await new Promise((r) => setTimeout(r, 10));
    const started = events.find((e) => e.type === 'run.started');
    expect(started?.type === 'run.started' && started.payload.modelProfiles[0]?.modelId).toBe(
      'gpt-test-b',
    );
    expect(context.responses.join('\n')).not.toContain('secret');
  });

  it('refuses an unknown provider, a built-in name, plain http elsewhere, a key and a stale revision; the file stays', async () => {
    const context = await start(makeFake());
    const { revision } = (await context.json('/model-config')).body;
    const before = readFileSync(join(context.workspace, '.corral-state', 'config.json'), 'utf-8');
    const endpoint = (patch: Record<string, unknown>) => ({
      id: 'local',
      name: 'Local',
      baseUrl: 'http://127.0.0.1:11434/v1',
      access: 'none',
      models: [{ id: 'llama3.2' }],
      ...patch,
    });
    const attempts: [number, Record<string, unknown>][] = [
      [400, { modelProfiles: [{ id: 'a', provider: 'nobody', model: 'm' }], modelProviders: [] }],
      [400, { modelProfiles: FAKE_PROFILES, modelProviders: [endpoint({ id: 'openai' })] }],
      [
        400,
        {
          modelProfiles: FAKE_PROFILES,
          modelProviders: [endpoint({ baseUrl: 'http://10.0.0.5/v1' })],
        },
      ],
      [400, { modelProfiles: FAKE_PROFILES, modelProviders: [endpoint({ apiKey: 'sk-x' })] }],
    ];
    for (const [status, body] of attempts) {
      const answer = await context.json('/model-config', {
        method: 'PUT',
        body: JSON.stringify({ revision, ...body }),
      });
      expect(answer.status, JSON.stringify(body)).toBe(status);
      expect(JSON.stringify(answer.body)).not.toContain('sk-x');
    }
    const stale = await context.json('/model-config', {
      method: 'PUT',
      body: JSON.stringify({ revision: 'old', modelProfiles: FAKE_PROFILES, modelProviders: [] }),
    });
    expect(stale.status).toBe(409);
    expect(readFileSync(join(context.workspace, '.corral-state', 'config.json'), 'utf-8')).toBe(
      before,
    );
  });

  it('reads externally changed model fields and revision from the same file snapshot', async () => {
    const context = await start(makeFake());
    const before = (await context.json('/model-config')).body;
    const path = join(context.workspace, '.corral-state', 'config.json');
    const current = JSON.parse(readFileSync(path, 'utf8'));
    current.modelProfiles[0].model = 'gpt-test-b';
    writeFileSync(path, JSON.stringify(current));
    const after = (await context.json('/model-config')).body;
    expect(after.revision).not.toBe(before.revision);
    expect(after.modelProfiles[0].model).toBe('gpt-test-b');
    const stale = await context.json('/model-config', {
      method: 'PUT',
      body: JSON.stringify({
        revision: before.revision,
        modelProfiles: before.modelProfiles,
        modelProviders: [],
      }),
    });
    expect(stale.status).toBe(409);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(current);
  });
});

describe('single-model sessions', () => {
  async function newSession(context: Awaited<ReturnType<typeof start>>) {
    const created = await context.json('/sessions', {
      method: 'POST',
      body: JSON.stringify({ projectId: 'default', title: 'Quick question' }),
    });
    expect(created.status).toBe(201);
    return created.body.session.sessionId as string;
  }
  const requestRun = (context: Awaited<ReturnType<typeof start>>, body: Record<string, unknown>) =>
    context.json('/runs', {
      method: 'POST',
      body: JSON.stringify({ schemaVersion: '0.1', mode: 'live', ...body }),
    });

  it('refuses a model switch if the workspace settings have become unreadable', async () => {
    const context = await start(makeFake());
    const { revision } = (await context.json('/model-config')).body;
    const file = join(context.workspace, '.corral-state', 'config.json');
    writeFileSync(file, '{');
    const result = await context.json('/model-availability', {
      method: 'PUT',
      body: JSON.stringify({
        revision,
        provider: 'openai',
        models: ['gpt-test-a'],
        enabled: false,
      }),
    });
    expect(result.status).toBe(400);
    expect(result.body.error.code).toBe('SCHEMA_INVALID');
    expect(readFileSync(file, 'utf8')).toBe('{');
  });

  it('disables the provider model across named profiles and direct requests until re-enabled', async () => {
    const fake = makeFake({ env: { OPENAI_API_KEY: 'test-api-key' } });
    const context = await start(fake, [
      ...FAKE_PROFILES,
      { id: 'also-a', provider: 'openai', model: 'gpt-test-a' },
    ]);
    const sessionId = await newSession(context);
    const config = (await context.json('/model-config')).body;
    const set = (revision: string, models: string[], enabled: boolean) =>
      context.json('/model-availability', {
        method: 'PUT',
        body: JSON.stringify({ revision, provider: 'openai', models, enabled }),
      });
    const disabled = await set(config.revision, ['gpt-test-a'], false);
    expect(disabled.status).toBe(200);
    const updated = (await context.json('/model-config')).body;
    expect(updated.disabledModels).toEqual([{ provider: 'openai', model: 'gpt-test-a' }]);
    expect(updated.modelProfiles).toEqual(config.modelProfiles);
    expect((await set(config.revision, ['gpt-test-a'], true)).status).toBe(409);
    expect((await set(updated.revision, ['gpt-test-b', 'missing'], false)).status).toBe(404);
    const profiles = (await context.json('/model-profiles')).body;
    expect(
      profiles
        .filter((p: { disabled?: boolean }) => p.disabled)
        .map((p: { profileId: string }) => p.profileId),
    ).toEqual(['model-a', 'also-a']);
    expect(
      (await context.json('/meeting-judges')).body.map(
        (o: { judge: { profileId: string } }) => o.judge.profileId,
      ),
    ).toEqual(['model-b', 'openai:gpt-test-b-api-only']);
    for (const [index, modelProfile] of ['model-a', 'also-a', 'openai:gpt-test-a'].entries()) {
      const blocked = await requestRun(context, {
        sessionId,
        commandId: `disabled_${index}`,
        brief: 'Hello',
        choice: { modelProfile },
      });
      expect(blocked.body.runId).toBeNull();
    }
    expect(fake.seen.tokens).toHaveLength(0);
    expect((await set(updated.revision, ['gpt-test-a', 'gpt-test-b'], true)).status).toBe(200);
    fake.respond();
    const started = await requestRun(context, {
      sessionId,
      commandId: 'enabled_again',
      brief: 'Hello',
      choice: { modelProfile: 'also-a' },
    });
    expect(started.status).toBe(201);
    const transport = new HttpSseTransport({ baseUrl: context.server.url, fetch: context.call });
    expect(
      (
        await waitForProjection(
          transport,
          started.body.runId,
          (p) => p.status === 'succeeded' || p.status === 'failed',
        )
      ).status,
    ).toBe('succeeded');
  });

  it('finds and fixes a bug and answers a follow-up on one profile with no routing or delegation', async () => {
    const fake = makeFake();
    const context = await start(fake, [FAKE_PROFILES[0]!]);
    await signIn(context.json);
    const sessionId = await newSession(context);
    const transport = new HttpSseTransport({ baseUrl: context.server.url, fetch: context.call });
    let throughRunId: string | undefined;
    for (const [index, brief] of [
      'Find a bug.',
      'Fix the next bug.',
      'What did you change?',
    ].entries()) {
      fake.respond();
      const body = {
        sessionId,
        commandId: 'cmd_chat_' + index,
        brief,
        choice: { modelProfile: 'model-a' },
        ...(throughRunId ? { conversation: { throughRunId } } : {}),
      };
      const started = await requestRun(context, body);
      expect(started.status).toBe(201);
      const runId = started.body.runId;
      const done = await waitForProjection(
        transport,
        runId,
        (p) => p.status === 'succeeded' || p.status === 'failed',
      );
      expect(done.status).toBe('succeeded');
      expect(Object.keys(done.executions)).toHaveLength(1);
      expect(Object.keys(done.modelCalls)).toHaveLength(1);
      const saved = context.server.coordinator.getRunSnapshot(runId);
      expect(saved?.input.brief).toBe(brief);
      expect(saved?.main.modelProfile).toBe('model-a');
      const again = await requestRun(context, body);
      expect(again.status).toBe(200);
      expect(again.body).toEqual(started.body);
      throughRunId = runId;
    }
    expect((await transport.listRuns()).filter((run) => run.sessionId === sessionId)).toHaveLength(
      3,
    );
    expect(fake.seen.hostRequests).toHaveLength(0);
  });

  it('requires a signed-in profile and an existing session before calling a model', async () => {
    const fake = makeFake();
    const context = await start(fake);
    const sessionId = await newSession(context);
    const signedOut = await requestRun(context, {
      commandId: 'cmd_session_out',
      sessionId,
      brief: 'Hello',
      choice: { modelProfile: 'model-a' },
    });
    expect(signedOut.body.runId).toBeNull();
    expect(fake.seen.hostRequests).toHaveLength(0);

    await signIn(context.json);
    const missing = await requestRun(context, {
      commandId: 'cmd_session_missing',
      sessionId: 'session_missing',
      brief: 'Hello',
      choice: { modelProfile: 'model-a' },
    });
    expect(missing.status).toBe(404);
    expect(fake.seen.hostRequests).toHaveLength(0);

    const simulated = await requestRun(context, {
      commandId: 'cmd_session_mock',
      sessionId,
      brief: 'Compare three vendors',
      mode: 'mock',
      choice: { modelProfile: 'model-a' },
    });
    expect(simulated.status).toBe(201);
    expect(fake.seen.hostRequests).toHaveLength(0);
  });
});
