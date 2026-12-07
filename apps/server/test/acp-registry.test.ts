import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CatalogDiscovery } from '@corral/adapter-acp';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test, vi } from 'vitest';
import { ExternalAgentCatalogCache } from '../src/acp-registry/catalog.ts';
import { AgentRegistry, type CatalogDiscoverer } from '../src/acp-registry/service.ts';

test('registration cannot grant writes, missing binary is observed and migration replays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'registry-reopen-')),
    path = join(root, 'state.sqlite');
  let db = openDatabase(path);
  try {
    const registry = new AgentRegistry(
      db,
      () => 'agent_one',
      () => new Date(0).toISOString(),
    );
    const input = { preset: 'custom', name: 'Test', command: ['corral-no-such-acp-binary'] };
    expect(() => registry.register({ ...input, command: ['bad\0arg'] })).toThrow();
    expect(() => registry.register({ ...input, accessLevel: 'brokered_write' })).toThrow();
    const agent = await registry.register(input);
    expect(agent.writeCheckPassed).toBeNull();
    expect((await registry.check(agent.agentId)).probeState).toBe('not_found');
    db.pragma('user_version=57');
    db.close();
    db = openDatabase(path);
    const reopened = new AgentRegistry(
      db,
      () => 'unused',
      () => new Date(0).toISOString(),
    );
    expect(reopened.get(agent.agentId).probeState).toBe('not_found');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('registry admission checks the current registration and audited write version', async () => {
  const db = openDatabase(':memory:');
  try {
    const registry = new AgentRegistry(
      db,
      () => 'acp_one',
      () => new Date(0).toISOString(),
      async () => ({ probeState: 'ready', detectedVersion: '1.2.3' }),
    );
    const agent = await registry.register({ preset: 'custom', command: ['fixture'] });
    const role = { externalAgentId: agent.agentId, allowedWorkTools: ['read_file'] } as const;
    expect(() => registry.admit(role, true)).toThrow(/not ready/i);
    await registry.check(agent.agentId);
    expect(registry.admit(role, true)?.agentId).toBe(agent.agentId);
    expect(() => registry.admit({ ...role, allowedWorkTools: ['write_file'] }, false)).toThrow(
      /write/i,
    );
    registry.remove(agent.agentId);
    expect(() => registry.admit(role, true)).toThrow(/no such/i);
  } finally {
    db.close();
  }
});

const reported: CatalogDiscovery = {
  status: 'reported',
  agentVersion: '1.4.2',
  modelConfigId: 'model',
  defaultModelId: 'gemini-pro',
  models: [
    { modelId: 'gemini-pro', name: 'Gemini Pro', options: [] },
    { modelId: 'gemini-flash', name: 'Gemini Flash', options: null },
  ],
  options: [],
  warnings: [{ code: 'option_probe_failed', modelId: 'gemini-flash' }],
};
function catalogFixture(workspace = '/work/one') {
  const root = mkdtempSync(join(tmpdir(), 'acp-catalog-'));
  const file = join(root, 'config', 'external-agent-catalog-v1.json');
  const db = openDatabase(':memory:');
  let clock = 0;
  let ids = 0;
  const probe = vi.fn(async () => ({
    probeState: 'ready' as const,
    accessLevel: 'brokered_write' as const,
    detectedVersion: '1.4.2',
    authMethods: 'advertised' as const,
  }));
  const discover = vi.fn<CatalogDiscoverer>();
  const registry = new AgentRegistry(
    db,
    () => `agent_${ids++}`,
    () => new Date(clock++ * 60_000).toISOString(),
    probe,
    () => ({ version: '1.4.2', checkedAt: '2026-12-01T00:00:00Z' }),
    { cache: new ExternalAgentCatalogCache(file), discover, workspace },
  );
  return {
    root,
    file,
    db,
    probe,
    discover,
    registry,
    row: () =>
      (db.prepare('SELECT agent_json FROM external_agents').get() as { agent_json: string })
        .agent_json,
    close() {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('a check stays a check and a failed discovery leaves the check and write trust as they were', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'agy-acp' });
    expect(agent.observed).toMatchObject({
      binary: 'unknown',
      auth: 'unknown',
      catalog: { state: 'not_queried', models: [] },
      runnable: 'unknown',
    });
    const checked = await f.registry.check(agent.agentId);
    expect(f.discover).not.toHaveBeenCalled();
    expect(checked).toMatchObject({ accessLevel: 'brokered_write', authMethods: 'advertised' });
    expect(checked.observed).toMatchObject({
      binary: 'found',
      auth: 'unknown',
      catalog: { state: 'not_queried' },
      runnable: 'ready',
    });
    const before = f.row();

    f.discover.mockResolvedValueOnce({
      status: 'failed',
      reason: 'auth_required',
      agentVersion: '1.4.2',
      warnings: [],
    });
    const refused = await f.registry.discoverCatalog(agent.agentId);
    expect(f.row()).toBe(before);
    expect(f.probe).toHaveBeenCalledOnce();
    expect(refused.observed).toMatchObject({
      binary: 'found',
      auth: 'required',
      catalog: { state: 'failed', failure: { reason: 'auth_required' }, models: [] },
      runnable: 'ready',
    });

    f.discover.mockResolvedValueOnce(reported);
    const found = await f.registry.discoverCatalog(agent.agentId);
    expect(found.observed.auth).toBe('accepted');
    expect(found.observed.catalog).toMatchObject({
      state: 'reported',
      agentVersion: '1.4.2',
      defaultModelId: 'gemini-pro',
      failure: null,
      probeWarnings: [{ code: 'option_probe_failed', modelId: 'gemini-flash' }],
    });
    const observedAt = found.observed.catalog.observedAt;

    f.discover.mockResolvedValueOnce({
      status: 'failed',
      reason: 'session_refused',
      agentVersion: null,
      warnings: [],
    });
    const kept = await f.registry.discoverCatalog(agent.agentId);
    expect(kept.observed.catalog).toMatchObject({
      state: 'failed',
      observedAt,
      failure: { reason: 'session_refused' },
      models: [{ modelId: 'gemini-pro' }, { modelId: 'gemini-flash' }],
    });
    expect(f.row()).toBe(before);
    expect(f.discover).toHaveBeenCalledWith(['agy', 'acp']);

    const reopened = new AgentRegistry(
      f.db,
      () => 'unused',
      () => new Date(0).toISOString(),
      f.probe,
      undefined,
      {
        cache: new ExternalAgentCatalogCache(f.file),
        discover: f.discover,
        workspace: '/work/one',
      },
    );
    expect((await reopened.list()).agents[0]?.observed.catalog.models).toHaveLength(2);
    expect(readFileSync(f.file, 'utf8')).not.toMatch(/key|token|secret|prompt/i);
    expect(statSync(f.file).mode & 0o777).toBe(0o600);
  } finally {
    f.close();
  }
});

test('one discovery runs per command and a caller whose command changed gets a conflict', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'custom', command: ['agy', 'acp'] });
    let finish!: (result: CatalogDiscovery) => void;
    f.discover.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = f.registry.discoverCatalog(agent.agentId);
    const second = f.registry.discoverCatalog(agent.agentId);
    await vi.waitFor(() => expect(f.discover).toHaveBeenCalledOnce());
    f.registry.update(agent.agentId, { command: ['agy', 'acp', '--beta'] });
    finish(reported);
    await expect(first).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    await expect(second).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(f.registry.get(agent.agentId)).toMatchObject({ command: ['agy', 'acp', '--beta'] });
    expect((await f.registry.list()).agents[0]?.observed.catalog.state).toBe('not_queried');
  } finally {
    f.close();
  }
});

test('a registration removed during discovery ends that request in a revision conflict', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'custom', command: ['agy', 'acp'] });
    let finish!: (result: CatalogDiscovery) => void;
    f.discover.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = f.registry.discoverCatalog(agent.agentId);
    await vi.waitFor(() => expect(f.discover).toHaveBeenCalledOnce());
    f.registry.remove(agent.agentId);
    finish(reported);
    await expect(pending).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });
  } finally {
    f.close();
  }
});

test('agents sharing a command share one discovery but each caller gets its own registration', async () => {
  const f = catalogFixture();
  try {
    const a = await f.registry.register({ preset: 'custom', name: 'A', command: ['agy', 'acp'] });
    const b = await f.registry.register({ preset: 'custom', name: 'B', command: ['agy', 'acp'] });
    let finish!: (result: CatalogDiscovery) => void;
    f.discover.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const first = f.registry.discoverCatalog(a.agentId);
    const second = f.registry.discoverCatalog(b.agentId);
    await vi.waitFor(() => expect(f.discover).toHaveBeenCalledOnce());
    finish(reported);
    expect((await first).agentId).toBe(a.agentId);
    expect((await second).agentId).toBe(b.agentId);
    expect((await second).observed.catalog.state).toBe('reported');
    expect(f.discover).toHaveBeenCalledOnce();
  } finally {
    f.close();
  }
});

test('a row stored before sign-in methods were recorded can still be checked and edited', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'custom', command: ['agy', 'acp'] });
    const { authMethods: _dropped, ...legacy } = JSON.parse(f.row());
    f.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=?')
      .run(JSON.stringify(legacy), agent.agentId);
    expect((await f.registry.check(agent.agentId)).probeState).toBe('ready');
    f.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=?')
      .run(JSON.stringify(legacy), agent.agentId);
    expect(
      (await f.registry.update(agent.agentId, { command: ['agy', 'acp', '-v'] })).command,
    ).toEqual(['agy', 'acp', '-v']);
  } finally {
    f.close();
  }
});

test('the cache file keeps no command text and separates workspaces and resolved executables', async () => {
  const f = catalogFixture('/work/one');
  const bins = ['one', 'two'].map((name) => {
    const dir = join(f.root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'agy-fixture'), '#!/bin/sh\n');
    chmodSync(join(dir, 'agy-fixture'), 0o755);
    return dir;
  });
  vi.stubEnv('PATH', bins[0]);
  try {
    const agent = await f.registry.register({
      preset: 'custom',
      command: ['agy-fixture', 'acp', '--token=sk-fixture-secret'],
    });
    f.discover.mockResolvedValue(reported);
    await f.registry.discoverCatalog(agent.agentId);
    const text = readFileSync(f.file, 'utf8');
    expect(text).not.toMatch(/agy-fixture|--token|sk-fixture-secret|\/work\/one/);
    expect(Object.keys(JSON.parse(text).agents)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    const state = async (registry: AgentRegistry) =>
      (await registry.list()).agents[0]?.observed.catalog.state;
    expect(await state(f.registry)).toBe('reported');
    vi.stubEnv('PATH', bins[1]);
    expect(await state(f.registry)).toBe('not_queried');
    vi.stubEnv('PATH', bins[0]);
    const other = new AgentRegistry(
      f.db,
      () => 'unused',
      () => new Date(0).toISOString(),
      f.probe,
      undefined,
      {
        cache: new ExternalAgentCatalogCache(f.file),
        discover: f.discover,
        workspace: '/work/two',
      },
    );
    expect(await state(other)).toBe('not_queried');
  } finally {
    vi.unstubAllEnvs();
    f.close();
  }
});

test('a cache file in the old command-keyed format is removed when first read', () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-cache-legacy-'));
  const file = join(root, 'external-agent-catalog-v1.json');
  const command = ['agy', 'acp', '--token=sk-legacy-secret'];
  try {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        agents: {
          [JSON.stringify(command)]: { command, reported: null, failure: null, confirmed: [] },
        },
      }),
    );
    const cache = new ExternalAgentCatalogCache(file);
    expect(existsSync(file) ? readFileSync(file, 'utf8') : '').not.toContain('sk-legacy-secret');
    expect(cache.read('a'.repeat(64))).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a catalog of the largest size a discovery can record reloads intact', () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-cache-large-'));
  const file = join(root, 'external-agent-catalog-v1.json');
  const text = (seed: string) => seed.padEnd(200, 'x');
  const options = Array.from({ length: 16 }, (_, option) => ({
    id: `option-${option}`,
    name: text(`Option ${option}`),
    category: 'thought_level',
    currentValue: text('choice-0'),
    choices: Array.from({ length: 16 }, (_, choice) => ({
      value: text(`choice-${choice}`),
      name: text(`Choice ${choice}`),
    })),
  }));
  const large: CatalogDiscovery = {
    ...reported,
    models: Array.from({ length: 200 }, (_, model) => ({
      modelId: text(`model-${model}`),
      name: text(`Model ${model}`),
      options,
    })),
  };
  try {
    new ExternalAgentCatalogCache(file).record('c'.repeat(64), large, '2026-12-01T00:00:00.000Z');
    expect(statSync(file).size).toBeGreaterThan(16 * 1024 * 1024);
    expect(new ExternalAgentCatalogCache(file).read('c'.repeat(64))?.reported?.models).toHaveLength(
      200,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cache writes merge with what another process wrote and break a stale lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-cache-lock-'));
  const file = join(root, 'external-agent-catalog-v1.json');
  try {
    const first = new ExternalAgentCatalogCache(file);
    const second = new ExternalAgentCatalogCache(file);
    first.record('a'.repeat(64), reported, '2026-12-01T00:00:00.000Z');
    writeFileSync(`${file}.lock`, '');
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${file}.lock`, old, old);
    second.record('b'.repeat(64), reported, '2026-12-01T00:01:00.000Z');
    expect(Object.keys(JSON.parse(readFileSync(file, 'utf8')).agents).sort()).toEqual([
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('admission refuses agent settings on a writer role or a role without an agent', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'agy-acp' });
    await f.registry.check(agent.agentId);
    const externalAgentConfig = { model: { configId: 'model', value: 'gemini-pro' } };
    const review = {
      externalAgentId: agent.agentId,
      externalAgentConfig,
      allowedWorkTools: ['read_file'],
      outputContract: 'review',
    };
    expect(f.registry.admit(review, true)?.agentId).toBe(agent.agentId);
    expect(() => f.registry.admit({ ...review, outputContract: 'text' }, true)).toThrow(
      /review roles/i,
    );
    const { externalAgentId: _agent, ...unbound } = review;
    expect(() => f.registry.admit(unbound, true)).toThrow(/external agent/i);
    expect(() =>
      f.registry.admit(
        {
          ...review,
          externalAgentConfig: {
            ...externalAgentConfig,
            reasoning: { configId: 'model', value: 'x' },
          },
        },
        true,
      ),
    ).toThrow(/different options/i);
  } finally {
    f.close();
  }
});
