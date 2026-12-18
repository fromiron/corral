import {
  type AgentConfig,
  DEFAULT_LIMITS,
  type ModelProfileSnapshot,
  type PermissionMode,
  type PermissionModeSource,
  type PlaybookSnapshot,
  type RunInput,
  type RunLimits,
  type StartRunRequest,
} from '@corral/contracts';

export function agentConfig(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return {
    name: 'Assistant',
    prompt: 'Answer directly. State what you verified.',
    modelProfile: 'model-a',
    allowedWorkTools: [],
    allowedCollaborationTools: ['read_artifact', 'ask_user', 'update_plan'],
    outputContract: 'text',
    ...overrides,
  };
}

export function runRequest(overrides: Partial<StartRunRequest> = {}): StartRunRequest {
  const main = overrides.main ?? agentConfig();
  const mode = overrides.mode ?? 'mock';
  const playbook = overrides.playbook;
  const { externalAgentId, externalAgentConfig } = main;
  return {
    schemaVersion: '0.1',
    commandId: 'cmd_start',
    input: { brief: 'Compare two options using primary sources.', criteria: ['Cite sources.'] },
    main,
    mode,
    limits: { ...DEFAULT_LIMITS },
    options: {
      choice: {
        modelProfile: main.modelProfile,
        ...(main.reasoning ? { reasoning: main.reasoning } : {}),
        ...(externalAgentId
          ? {
              externalAgent: {
                agentId: externalAgentId,
                ...(externalAgentConfig ? { config: externalAgentConfig } : {}),
              },
            }
          : {}),
      },
      mode,
      ...(playbook
        ? {
            playbook:
              playbook.scope === 'draft'
                ? { kind: 'draft', content: playbook.content }
                : {
                    kind: 'saved',
                    ref: { scope: playbook.scope, id: playbook.id, hash: playbook.hash },
                  },
          }
        : {}),
    },
    ...overrides,
  };
}

interface Snapshot {
  requestId: string;
  round: number;
  specHash: string;
  permissionMode: PermissionMode;
  permissionModeSource: PermissionModeSource;
  input: RunInput;
  main: AgentConfig;
  advisor?: AgentConfig;
  playbook?: PlaybookSnapshot;
  limits: RunLimits;
  mode: 'mock' | 'live';
  models: Record<string, ModelProfileSnapshot>;
  criteriaVersionId: string;
  startedAt: string;
}

export function runSnapshot<T extends Partial<Snapshot> = {}>(overrides?: T): Snapshot & T {
  const { main, input, limits, mode } = runRequest();
  const profile = overrides?.main?.modelProfile ?? main.modelProfile;
  const snapshot: Snapshot = {
    requestId: 'request_0001',
    round: 1,
    specHash: 'a'.repeat(64),
    permissionMode: 'auto',
    permissionModeSource: 'builtin',
    main,
    input,
    limits,
    mode,
    models: { [profile]: { profile, provider: null, modelId: null, auth: 'mock' } },
    criteriaVersionId: 'crit_0001',
    startedAt: '2026-10-15T00:00:00.000Z',
  };
  return Object.assign(snapshot, overrides) as Snapshot & T;
}
