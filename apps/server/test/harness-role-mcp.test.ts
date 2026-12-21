import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessProfile, RegisteredMcpServer } from '@corral/contracts';
import { openDatabase } from '@corral/storage-sqlite';
import { agentConfig, FakeClock } from '@corral/testkit';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  docsEcho,
  docsEdit,
  inheritedMcpNames,
  otherSearch,
  roleMcpCases,
} from '../../../packages/core/test/harness-role-mcp-cases.ts';
import { HarnessService } from '../src/harness/service.ts';

const root = mkdtempSync(join(tmpdir(), 'role-mcp-'));
const db = openDatabase(':memory:');
const service = new HarnessService({ root, db, clock: new FakeClock() });
const native = { profileId: 'native', revision: 1 };
const strict = { profileId: 'strict', revision: 1 };
const project = 'default';
const servers: RegisteredMcpServer[] = ['docs', 'other', 'unselected'].map((id) => ({
  id,
  name: id,
  transport: 'http',
  url: 'https://example.invalid/mcp',
  auth: { kind: 'none' },
  exposure: 'direct',
  timeoutMs: 1000,
}));
const profile: HarnessProfile = {
  name: 'External tools',
  policy: 'trusted-native',
  resources: [],
  allowedTools: ['read_artifact', ...inheritedMcpNames],
  mcpServerIds: ['docs', 'other'],
  startupCommands: [],
};

beforeAll(() => {
  service.projectTools.save(project, 0, { checks: [], lspServers: [], mcpServers: servers });
  service.saveProfile(native.profileId, 0, profile);
  service.saveProfile(strict.profileId, 0, { ...profile, policy: 'strict', mcpServerIds: [] });
});
beforeEach(() => {
  db.exec('SAVEPOINT mcp_case');
});
afterEach(() => {
  db.exec('ROLLBACK TO mcp_case; RELEASE mcp_case');
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it.each(roleMcpCases)('$title', (row) => {
  if (row.disabled)
    service.projectTools.save(project, 1, {
      checks: [],
      lspServers: [],
      mcpServers: servers.map((s) => (s.id === 'docs' ? { ...s, enabled: false } : s)),
    });
  const agent = agentConfig();
  if (row.binding !== 'none') agent.harness = row.binding === 'strict' ? strict : native;
  if (row.picks) agent.mcpTools = row.picks;
  const result = service.preview({ ...agent, purpose: 'main' }, project);
  const resolve = () => service.resolve(agent.harness, agent);
  if (row.problem) {
    const mcpProblem = {
      purpose: 'main',
      tools: row.picks?.map((ref) => ({ ...ref, reason: row.problem })),
    };
    expect(result).toEqual({ snapshot: null, problem: null, mcpProblem });
    expect(resolve).toThrow(expect.objectContaining({ mcpProblem }));
    if (row.binding === 'none') expect(service.store.listProfiles()).toHaveLength(2);
    return;
  }
  expect(resolve()).toEqual(result.snapshot);
  if (!row.offered) {
    expect(result).toEqual({ snapshot: null, problem: null });
    expect(service.store.listProfiles()).toHaveLength(2);
    return;
  }
  expect(result.snapshot?.allowedTools).toEqual(['read_artifact', ...row.offered]);
  expect(result.snapshot?.projectTools?.mcpServerIds ?? []).toEqual(row.servers);
  if (!row.picks) expect(result).toEqual(service.preview(native, project));
});

it('pins separate requests independently, and upper layers can remove but not add a picked tool', () => {
  const readRequest = agentConfig({ harness: native, mcpTools: [docsEcho] });
  const editRequest = agentConfig({ harness: native, mcpTools: [docsEdit] });
  const before = service.resolve(native, readRequest);
  const other = service.resolve(native, editRequest);
  if (!before || !other) throw new Error('both snapshots must be pinned');
  expect(before.allowedTools).toEqual(['read_artifact', docsEcho.name]);
  expect(other.allowedTools).toEqual(['read_artifact', docsEdit.name]);
  expect(before.snapshotHash).not.toBe(other.snapshotHash);
  const narrowed = { profileId: 'narrow', revision: 1 };
  service.saveProfile(narrowed.profileId, 0, {
    ...profile,
    allowedTools: ['read_artifact', docsEcho.name],
    mcpServerIds: ['docs'],
  });
  service.setDefault('project', project, 0, narrowed);
  const result = service.preview(
    { purpose: 'main' as const, harness: native, mcpTools: [docsEcho, docsEdit, otherSearch] },
    project,
  );
  expect(result).toEqual({
    snapshot: null,
    problem: null,
    mcpProblem: {
      purpose: 'main',
      tools: [
        { ...docsEdit, reason: 'tool_not_allowed' },
        { ...otherSearch, reason: 'server_not_selected' },
      ],
    },
  });
  const explicit = service.preview({ ...readRequest, purpose: 'main' }, project).snapshot;
  expect(explicit?.allowedTools).toEqual(before.allowedTools);
  expect(explicit?.snapshotHash).toBe(service.preview(native, project).snapshot.snapshotHash);
});

it('empty picks and selected skills use the skills base; nonempty picks never inherit a native policy', () => {
  service.setDefault('project', project, 0, native);
  const agent = { purpose: 'main' as const, skills: [], mcpTools: [] };
  expect(service.preview(agent, project).snapshot?.policy).toBe('strict');
  expect(service.preview({ ...agent, mcpTools: [docsEcho] }, project)).toEqual({
    snapshot: null,
    problem: null,
    mcpProblem: { purpose: 'main', tools: [{ ...docsEcho, reason: 'execution_policy_required' }] },
  });
});

it('reports both a missing skill and the tools a strict default prevents', () => {
  service.setDefault('project', project, 0, strict);
  const missing = { resourceHash: '0'.repeat(64), entry: 'SKILL.md' };
  const agent = {
    purpose: 'main' as const,
    harness: native,
    skills: [missing],
    mcpTools: [docsEcho],
  };
  expect(service.preview(agent, project)).toEqual({
    snapshot: null,
    problem: {
      purpose: 'main',
      reason: 'unusable_skills',
      entries: [{ ...missing, reason: 'missing' }],
    },
    mcpProblem: { purpose: 'main', tools: [{ ...docsEcho, reason: 'execution_policy_required' }] },
  });
});
