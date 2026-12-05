import {
  ExternalAgent,
  type ExternalAgentList,
  RegisterExternalAgent,
  UpdateExternalAgent,
} from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import { conflict, FeatureError, missing } from '../repo-config/routes.ts';
import { type AgentProber, probeAgent } from './probe.ts';

const presets: ExternalAgentList['presets'] = [
  { preset: 'codex-acp', name: 'Codex ACP', command: ['codex-acp'] },
  { preset: 'claude-code-acp', name: 'Claude Code ACP', command: ['claude-agent-acp'] },
  { preset: 'agy-acp', name: 'Antigravity ACP', command: ['agy', 'acp'] },
];
const unchecked = {
  accessLevel: 'read_only',
  probeState: 'not_checked',
  detectedVersion: null,
  writeCheckPassed: null,
  lastCheckedAt: null,
  diagnostics: null,
} as const;
export class AgentRegistry {
  private readonly db: Db;
  private readonly id: () => string;
  private readonly now: () => string;
  private readonly probe: AgentProber;
  constructor(db: Db, id: () => string, now: () => string, probe: AgentProber = probeAgent) {
    this.db = db;
    this.id = id;
    this.now = now;
    this.probe = probe;
  }
  list(): ExternalAgentList {
    return {
      agents: (
        this.db.prepare('SELECT agent_json FROM external_agents ORDER BY rowid').all() as {
          agent_json: string;
        }[]
      ).map((r) => ExternalAgent.parse(JSON.parse(r.agent_json))),
      presets,
    };
  }
  get(id: string) {
    const row = this.db
      .prepare('SELECT agent_json FROM external_agents WHERE agent_id=?')
      .get(id) as { agent_json: string } | undefined;
    if (!row) throw missing('No such external agent');
    return ExternalAgent.parse(JSON.parse(row.agent_json));
  }
  admit(
    role: { externalAgentId?: string; allowedWorkTools: readonly string[] },
    requireReady: boolean,
  ) {
    if (!role.externalAgentId) return null;
    const agent = this.get(role.externalAgentId);
    if (requireReady && agent.probeState !== 'ready')
      throw new FeatureError(409, 'CAPABILITY_DENIED', 'External agent is not ready');
    const writable =
      agent.accessLevel === 'brokered_write' &&
      agent.detectedVersion !== null &&
      agent.writeCheckPassed?.version === agent.detectedVersion;
    if (
      !writable &&
      role.allowedWorkTools.some((t) =>
        ['write_file', 'delete_file', 'move_file', 'run_command'].includes(t),
      )
    )
      throw new FeatureError(
        403,
        'CAPABILITY_DENIED',
        'External agent has no passed write check for this version',
      );
    return agent;
  }
  register(raw: unknown) {
    const input = RegisterExternalAgent.parse(raw),
      preset = presets.find((p) => p.preset === input.preset);
    const agent = ExternalAgent.parse({
      agentId: this.id(),
      preset: input.preset,
      name: input.name ?? preset?.name ?? 'Custom ACP',
      command: input.command ?? preset?.command,
      protocol: 'acp-v1',
      ...unchecked,
    });
    this.db
      .prepare('INSERT INTO external_agents VALUES(?,?)')
      .run(agent.agentId, JSON.stringify(agent));
    return agent;
  }
  private replace(old: ExternalAgent, data: ExternalAgent) {
    const agent = ExternalAgent.parse(data);
    const result = this.db
      .prepare('UPDATE external_agents SET agent_json=? WHERE agent_id=? AND agent_json=?')
      .run(JSON.stringify(agent), old.agentId, JSON.stringify(old));
    if (!result.changes) throw conflict('External agent registration changed');
    return agent;
  }
  update(id: string, raw: unknown) {
    const old = this.get(id);
    if (old.preset !== 'custom') throw conflict('Only custom agent commands can be edited');
    return this.replace(old, { ...old, ...UpdateExternalAgent.parse(raw), ...unchecked });
  }
  remove(id: string) {
    this.get(id);
    this.db.prepare('DELETE FROM external_agents WHERE agent_id=?').run(id);
    return { removed: true };
  }
  async check(id: string) {
    const old = this.get(id);
    const result = await this.probe(old.command).catch(() => ({
      probeState: 'handshake_failed' as const,
      accessLevel: 'write_denied' as const,
      detectedVersion: null,
    }));
    const version = result.detectedVersion;
    return this.replace(old, {
      ...old,
      ...unchecked,
      probeState: result.probeState,
      accessLevel:
        result.probeState === 'ready' && result.accessLevel !== 'write_denied'
          ? 'read_only'
          : 'write_denied',
      detectedVersion:
        typeof version === 'string' && /^[\w.+-]{1,64}$/.test(version) ? version : null,
      lastCheckedAt: this.now(),
      diagnostics: result.probeState === 'ready' ? null : result.probeState.replaceAll('_', ' '),
    });
  }
}
