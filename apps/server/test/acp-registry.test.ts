import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '@corral/storage-sqlite';
import { expect, test } from 'vitest';
import { AgentRegistry } from '../src/acp-registry/service.ts';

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
    const agent = registry.register(input);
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
    const agent = registry.register({ preset: 'custom', command: ['fixture'] });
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
