import type {
  ExternalAgentList,
  ExternalAgentObserved,
  ExternalAgentView,
  RegressionEval,
  SharedScenarioLaunch,
} from '@corral/contracts';
import { ABSENT, type ProjectAutomationClient } from '../workbench/automation.ts';

const PRESETS: ExternalAgentList['presets'] = [
  { preset: 'codex-acp', name: 'Codex ACP', command: ['codex-acp'] },
  { preset: 'claude-code-acp', name: 'Claude Code ACP', command: ['claude-agent-acp'] },
  { preset: 'agy-acp', name: 'Antigravity ACP', command: ['agy', 'acp'] },
];

const UNCHECKED = {
  protocol: 'acp-v1',
  accessLevel: 'read_only',
  probeState: 'not_checked',
  detectedVersion: null,
  authMethods: null,
  writeCheckPassed: null,
  lastCheckedAt: null,
  diagnostics: null,
} as const;

const NOT_QUERIED: ExternalAgentObserved['catalog'] = {
  state: 'not_queried',
  observedAt: null,
  agentVersion: null,
  modelConfigId: null,
  defaultModelId: null,
  models: [],
  options: [],
  probeWarnings: [],
  failure: null,
  confirmed: [],
};
const OBSERVED: ExternalAgentObserved = {
  binary: 'unknown',
  auth: 'unknown',
  catalog: NOT_QUERIED,
  runnable: 'unknown',
};

const needsServer = (what: string) => () =>
  Promise.reject(new Error(`${what} require the local server.`));

export function createDemoAutomation({
  newId = () => `agent_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
  now = () => new Date().toISOString(),
}: {
  newId?: () => string;
  now?: () => string;
} = {}): ProjectAutomationClient {
  let agents: ExternalAgentView[] = [];
  const evals = new Map<string, RegressionEval[]>();
  const find = (agentId: string) => {
    const agent = agents.find((item) => item.agentId === agentId);
    if (!agent) throw new Error('No such external agent');
    return agent;
  };
  const replace = (next: ExternalAgentView) => {
    agents = agents.map((item) => (item.agentId === next.agentId ? next : item));
    return next;
  };
  return {
    sharedConfig: async () => ABSENT,
    trustSharedConfig: needsServer('Shared config'),
    revokeSharedConfig: async () => ABSENT,
    sharedScenarioLaunch: async (): Promise<SharedScenarioLaunch | null> => null,
    setSharedScenarioTrust: needsServer('Shared config'),
    harnessProposals: async () => [],
    createHarnessProposal: needsServer('Harness proposals'),
    editHarnessProposal: needsServer('Harness proposals'),
    applyHarnessProposal: needsServer('Harness proposals'),
    dismissHarnessProposal: needsServer('Harness proposals'),
    prImages: async () => ({ config: { mode: 'off' }, originRepository: null }),
    savePrImages: needsServer('Captures in pull requests'),
    checkPrImages: needsServer('Captures in pull requests'),
    createPrReviewSession: needsServer('PR review'),
    listProjectPullRequests: needsServer('Pull requests'),
    refreshPrReviewSession: needsServer('PR review'),
    reviewSharedConfig: async () => ABSENT,
    trustReviewSharedConfig: needsServer('PR review'),
    regressionEvals: async (sessionId) => evals.get(sessionId) ?? [],
    createRegressionEval: async (sessionId, input) => {
      const saved = evals.get(sessionId) ?? [];
      if (saved.some((item) => item.id === input.id))
        throw new Error('An eval with this name already exists');
      const created: RegressionEval = {
        ...input,
        schemaVersion: 1,
        source: { ...input.source, sessionId },
        status: 'not_run',
        createdAt: now(),
      };
      evals.set(sessionId, [...saved, created]);
      return created;
    },
    externalAgents: async () => ({ agents, presets: PRESETS }),
    registerExternalAgent: async (input) => {
      const preset = PRESETS.find((item) => item.preset === input.preset);
      const agent: ExternalAgentView = {
        agentId: newId(),
        name: input.name ?? preset?.name ?? 'Custom ACP',
        preset: input.preset,
        command: input.command ?? preset?.command ?? [],
        ...UNCHECKED,
        observed: OBSERVED,
      };
      agents = [...agents, agent];
      return agent;
    },
    updateExternalAgent: async (agentId, command) =>
      replace({ ...find(agentId), command, ...UNCHECKED, observed: OBSERVED }),
    removeExternalAgent: async (agentId) => {
      find(agentId);
      agents = agents.filter((item) => item.agentId !== agentId);
      return { removed: true };
    },
    checkExternalAgent: async (agentId) =>
      replace({
        ...find(agentId),
        ...UNCHECKED,
        probeState: 'not_found',
        accessLevel: 'write_denied',
        lastCheckedAt: now(),
        diagnostics: 'not found',
        observed: { ...find(agentId).observed, binary: 'missing', runnable: 'blocked' },
      }),
    discoverExternalAgentCatalog: async (agentId) => {
      const agent = find(agentId);
      return replace({
        ...agent,
        observed: {
          ...agent.observed,
          catalog: {
            ...agent.observed.catalog,
            state: 'failed',
            failure: { reason: 'not_found', at: now(), warnings: [] },
          },
        },
      });
    },
  };
}
