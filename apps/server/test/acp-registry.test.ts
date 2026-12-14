import { createHash } from 'node:crypto';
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
import type { AgentProber } from '../src/acp-registry/probe.ts';
import { AgentRegistry, type CatalogDiscoverer } from '../src/acp-registry/service.ts';

test('registration takes no access fields, missing binary is observed and migration replays', async () => {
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
    expect(agent).not.toHaveProperty('accessLevel');
    expect(agent).not.toHaveProperty('writeCheckPassed');
    expect((await registry.check(agent.agentId)).probeState).toBe('not_found');
    const stored = (agentId: string, preset: string, name: string) =>
      db.prepare('INSERT INTO external_agents VALUES(?,?)').run(
        agentId,
        JSON.stringify({
          agentId,
          name,
          preset,
          command: ['fixture', 'acp'],
          protocol: 'acp-v1',
          accessLevel: 'brokered_write',
          probeState: 'ready',
          detectedVersion: '1.0',
          authMethods: 'advertised',
          writeCheckPassed: { version: '1.0', checkedAt: '2026-01-01T00:00:00Z' },
          lastCheckedAt: '2026-01-01T00:00:00Z',
          diagnostics: null,
        }),
      );
    stored('agent_old', 'custom', 'Old');
    stored('agent_agy', 'agy-acp', 'Antigravity ACP');
    const dormantAgent = () =>
      db
        .prepare('SELECT agent_json FROM external_agents WHERE agent_id=?')
        .pluck()
        .get('agent_agy');
    const previousAntigravity = dormantAgent();
    expect(previousAntigravity).toEqual(expect.any(String));
    db.pragma('user_version=57');
    db.close();
    db = openDatabase(path);
    const reopened = new AgentRegistry(
      db,
      () => 'unused',
      () => new Date(0).toISOString(),
    );
    expect(reopened.get(agent.agentId).probeState).toBe('not_checked');
    expect(reopened.get('agent_old')).toEqual({
      agentId: 'agent_old',
      name: 'Old',
      preset: 'custom',
      command: ['fixture', 'acp'],
      protocol: 'acp-v1',
      probeState: 'not_checked',
      detectedVersion: null,
      authMethods: null,
      lastCheckedAt: null,
      diagnostics: null,
    });
    expect(reopened.get('agent_agy')).toMatchObject({
      agentId: 'agent_agy',
      preset: 'agy-acp',
      command: ['fixture', 'acp'],
      probeState: 'not_checked',
    });
    const reopenedList = await reopened.list();
    expect(reopenedList.agents.map(({ agentId }) => agentId)).toContain('agent_agy');
    expect(reopenedList.presets).toContainEqual({
      preset: 'agy-acp',
      name: 'Antigravity',
      command: ['agy', 'acp'],
    });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test('registry admission checks the registration only, not the check result or the role kind', async () => {
  const db = openDatabase(':memory:');
  try {
    const registry = new AgentRegistry(
      db,
      () => 'acp_one',
      () => new Date(0).toISOString(),
      async () => ({ probeState: 'ready', detectedVersion: '1.2.3' }),
    );
    const agent = await registry.register({ preset: 'custom', command: ['fixture'] });
    const role = { externalAgentId: agent.agentId, allowedWorkTools: ['read_file'] };
    const writer = { ...role, allowedWorkTools: ['write_file'], outputContract: 'text' };
    expect(registry.admit(role)?.agentId).toBe(agent.agentId);
    expect(registry.admit(writer)?.agentId).toBe(agent.agentId);
    registry.remove(agent.agentId);
    expect(() => registry.admit(role)).toThrow(/no such/i);
  } finally {
    db.close();
  }
});

test('uses stored environment overrides for agent operations without echoing values in settings', async () => {
  const db = openDatabase(':memory:');
  const probe = vi.fn(async () => ({ probeState: 'ready' as const }));
  const discover = vi.fn(async (): Promise<CatalogDiscovery> => reported);
  const login = vi.fn(async () => ({
    status: 'started' as const,
    url: null,
    cancel: vi.fn(async () => {}),
    finished: new Promise<boolean>(() => {}),
  }));
  const registry = new AgentRegistry(
    db,
    () => 'agent_env',
    () => new Date(0).toISOString(),
    probe,
    {
      discover,
      login,
    },
  );
  try {
    const agent = await registry.register({ preset: 'codex-acp' });
    const value = 'fixture-private-acp-value';
    const env = [
      { name: 'ACP_PRIVATE', value },
      { name: 'INHERITED', value: null },
    ];
    const updated = await registry.update(agent.agentId, {
      environment: env,
      customModels: ['private-model'],
    });
    expect(updated.environment).toEqual([
      { name: 'ACP_PRIVATE', kind: 'set' },
      { name: 'INHERITED', kind: 'unset' },
    ]);
    expect(updated.customModels).toEqual(['private-model']);
    expect(JSON.stringify(await registry.list())).not.toContain(value);
    await registry.update(agent.agentId, { environment: [{ name: 'ACP_PRIVATE' }] });
    await registry.check(agent.agentId);
    await registry.discoverCatalog(agent.agentId);
    await registry.login(agent.agentId);
    for (const operation of [probe, discover, login]) {
      expect(operation).toHaveBeenLastCalledWith(agent.command, [env[0]], 'auto');
    }
    expect(registry.get(agent.agentId).customModels).toEqual(['private-model']);
  } finally {
    await registry.close();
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
  const probe = vi.fn<AgentProber>(async () => ({
    probeState: 'ready' as const,
    detectedVersion: '1.4.2',
    authMethods: 'advertised' as const,
  }));
  const discover = vi.fn<CatalogDiscoverer>();
  const registry = new AgentRegistry(
    db,
    () => `agent_${ids++}`,
    () => new Date(clock++ * 60_000).toISOString(),
    probe,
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

test('a managed npm adapter keeps the original catalog but uses the current Node after the AppImage moves', async () => {
  const f = catalogFixture();
  try {
    const missing = join(f.root, 'old-mount', 'node');
    const script = join(f.root, 'installed', 'cli.js');
    const command = [missing, script, '--acp'];
    const previous = await f.registry.register({ preset: 'custom', command });
    const installation = {
      id: 'codex-acp',
      version: '2.14.1',
      distribution: 'npx',
      integrity: 'registry',
    };
    f.db
      .prepare(
        "UPDATE external_agents SET agent_json=json_set(agent_json,'$.installation',json(?)) WHERE agent_id=?",
      )
      .run(JSON.stringify(installation), previous.agentId);
    const cache = new ExternalAgentCatalogCache(f.file);
    cache.record(f.registry.catalogKey(missing, command), reported, new Date(0).toISOString());
    const login = vi.fn(async () => ({ status: 'no_method' as const }));
    const registry = new AgentRegistry(
      f.db,
      () => 'custom_runner',
      () => new Date(0).toISOString(),
      f.probe,
      {
        workspace: '/work/one',
        cache,
        discover: f.discover,
        login,
      },
    );
    const old = (await registry.list()).agents[0];
    expect(old?.observed.catalog.models).toEqual(reported.models);
    expect(f.probe).not.toHaveBeenCalled();
    expect(f.discover).not.toHaveBeenCalled();
    const current = [process.execPath, script, '--acp'];
    expect(old?.command).toEqual(current);
    expect((await registry.check(previous.agentId)).observed.catalog.state).toBe('reported');
    await expect(registry.login(previous.agentId)).rejects.toMatchObject({
      code: 'CAPABILITY_DENIED',
    });
    f.discover.mockResolvedValueOnce(reported);
    await registry.discoverCatalog(previous.agentId);
    for (const op of [f.probe, f.discover, login])
      expect(op).toHaveBeenCalledWith(current, undefined, 'auto');
    const explicit = await registry.register({ preset: 'custom', command });
    expect(explicit.observed.catalog.state).toBe('not_queried');
    await registry.check(explicit.agentId);
    expect(f.probe).toHaveBeenLastCalledWith(command, undefined, 'auto');
    await registry.close();
  } finally {
    f.close();
  }
});

test('a check stays a check and a failed discovery leaves the check as it was', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'codex-acp' });
    expect(agent.observed).toMatchObject({
      binary: 'unknown',
      auth: 'unknown',
      catalog: { state: 'not_queried', models: [] },
      runnable: 'unknown',
    });
    const checked = await f.registry.check(agent.agentId);
    expect(f.discover).not.toHaveBeenCalled();
    expect(checked).toMatchObject({ probeState: 'ready', authMethods: 'advertised' });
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
    expect(f.discover).toHaveBeenCalledWith(['codex-acp'], undefined, 'auto');

    const reopened = new AgentRegistry(
      f.db,
      () => 'unused',
      () => new Date(0).toISOString(),
      f.probe,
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

test('default negotiation does not infer v1 from a catalog without a version', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'codex-acp' });
    f.discover.mockResolvedValueOnce(reported);
    const found = await f.registry.discoverCatalog(agent.agentId);
    expect(found.observed.catalog).toMatchObject({ state: 'reported', protocolVersion: null });
  } finally {
    f.close();
  }
});

test('default negotiation shares only the auto catalog, excluding legacy and pinned versions', async () => {
  const f = catalogFixture();
  try {
    const command = [process.execPath];
    const legacyKey = createHash('sha256')
      .update(JSON.stringify(['/work/one', process.execPath, [], 'isolated']))
      .digest('hex');
    const key = f.registry.catalogKey(process.execPath, command);
    expect(key).not.toBe(legacyKey);
    expect(key).toBe(f.registry.catalogKey(process.execPath, command, undefined, 'auto'));
    const agent = await f.registry.register({ preset: 'custom', command });
    f.discover.mockResolvedValue(reported);
    await f.registry.discoverCatalog(agent.agentId);
    await f.registry.check(agent.agentId);
    expect(await f.registry.update(agent.agentId, { protocolPreference: 'auto' })).toMatchObject({
      probeState: 'ready',
      observed: { catalog: { state: 'reported', protocolVersion: null } },
    });
    for (const protocolPreference of ['v1', 'v2'] as const) {
      const pinned = await f.registry.register({ preset: 'custom', command, protocolPreference });
      expect(pinned.observed.catalog.state).toBe('not_queried');
      const result = await f.registry.discoverCatalog(pinned.agentId);
      expect(f.discover).toHaveBeenLastCalledWith(command, undefined, protocolPreference);
      expect(result.observed.catalog.protocolVersion).toBe(protocolPreference === 'v1' ? 1 : null);
    }
  } finally {
    f.close();
  }
});

test('a protocol preference change discards old diagnosis and uses a different discovery key', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'codex-acp', protocolPreference: 'v2' });
    expect(agent.protocolPreference).toBe('v2');
    f.probe.mockResolvedValueOnce({
      probeState: 'ready',
      detectedVersion: '3.0.0',
      detectedProtocolVersion: 2,
      authMethods: 'advertised',
    });
    expect(await f.registry.check(agent.agentId)).toMatchObject({
      detectedVersion: '3.0.0',
      detectedProtocolVersion: 2,
    });
    f.discover.mockResolvedValueOnce({ ...reported, protocolVersion: 2 });
    expect(await f.registry.discoverCatalog(agent.agentId)).toMatchObject({
      observed: { catalog: { state: 'reported', protocolVersion: 2 } },
    });
    expect(f.discover).toHaveBeenLastCalledWith(['codex-acp'], undefined, 'v2');

    const changed = await f.registry.update(agent.agentId, { protocolPreference: 'v1' });
    expect(changed).toMatchObject({
      protocolPreference: 'v1',
      probeState: 'not_checked',
      detectedProtocolVersion: null,
      observed: { catalog: { state: 'not_queried', models: [] } },
    });

    let publish: (result: CatalogDiscovery) => void = () => {};
    f.discover.mockReturnValueOnce(
      new Promise((resolve) => {
        publish = resolve;
      }),
    );
    const pending = f.registry.discoverCatalog(agent.agentId);
    await vi.waitFor(() => expect(f.discover).toHaveBeenCalledTimes(2));
    await f.registry.update(agent.agentId, { protocolPreference: 'auto' });
    publish({ ...reported, protocolVersion: 1 });
    await expect(pending).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect((await f.registry.list()).agents[0]?.observed.catalog.state).toBe('not_queried');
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

test('admission takes agent settings on any role kind and refuses them without an agent', async () => {
  const f = catalogFixture();
  try {
    const agent = await f.registry.register({ preset: 'codex-acp' });
    const externalAgentConfig = { model: { configId: 'model', value: 'gemini-pro' } };
    const review = {
      externalAgentId: agent.agentId,
      externalAgentConfig,
      allowedWorkTools: ['read_file'],
      outputContract: 'review',
    };
    const writer = { ...review, outputContract: 'text', allowedWorkTools: ['write_file'] };
    expect(f.registry.admit(review)?.agentId).toBe(agent.agentId);
    expect(f.registry.admit(writer)?.agentId).toBe(agent.agentId);
    const { externalAgentId: _agent, ...unbound } = review;
    expect(() => f.registry.admit(unbound)).toThrow(/external agent/i);
    expect(() =>
      f.registry.admit({
        ...review,
        externalAgentConfig: {
          ...externalAgentConfig,
          reasoning: { configId: 'model', value: 'x' },
        },
      }),
    ).toThrow(/different options/i);
  } finally {
    f.close();
  }
});

test('sign-in returns the address the agent gave, replaces an earlier attempt and refuses an agent with no method', async () => {
  const db = openDatabase(':memory:');
  try {
    const cancelled: string[] = [];
    const attempts: string[] = [];
    const registry = new AgentRegistry(
      db,
      () => `agent_${attempts.length}`,
      () => new Date(0).toISOString(),
      undefined,
      {
        login: async (command) => {
          if (command[0] === 'silent') return { status: 'no_method' };
          const attempt = `attempt-${attempts.length + 1}`;
          attempts.push(attempt);
          return {
            status: 'started',
            url: `https://example.com/device?${attempt}`,
            finished: new Promise<boolean>(() => {}),
            cancel: async () => {
              cancelled.push(attempt);
            },
          };
        },
      },
    );
    const agent = await registry.register({ preset: 'custom', command: ['fixture'] });
    expect(await registry.login(agent.agentId)).toEqual({
      url: 'https://example.com/device?attempt-1',
    });
    expect(await registry.login(agent.agentId)).toEqual({
      url: 'https://example.com/device?attempt-2',
    });
    expect(cancelled).toEqual(['attempt-1']);
    expect(registry.get(agent.agentId).probeState).toBe('not_checked');
    const silent = await registry.register({ preset: 'custom', command: ['silent'] });
    await expect(registry.login(silent.agentId)).rejects.toMatchObject({
      status: 403,
      code: 'CAPABILITY_DENIED',
    });
    await expect(registry.login('agent_none')).rejects.toMatchObject({ code: 'TARGET_NOT_FOUND' });
    await registry.close();
    expect(cancelled).toEqual(['attempt-1', 'attempt-2']);
  } finally {
    db.close();
  }
});
