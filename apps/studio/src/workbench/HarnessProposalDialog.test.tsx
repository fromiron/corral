// @vitest-environment jsdom
import { ApiError } from '@corral/client';
import type {
  CreateProposal,
  ExperienceCandidate,
  HarnessProposal,
  RegressionEval,
} from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../../packages/react/src/messages/en.json' with { type: 'json' };
import type { ProjectAutomationClient } from './automation.ts';
import { useHarnessProposal } from './HarnessProposalDialog.tsx';
import type { ProposalContext } from './harnessProposal.ts';
import { ProjectMaterials } from './ProjectMaterials.tsx';
import { type EvalContext, useRegressionEval } from './RegressionEvalDialog.tsx';

vi.mock('../projects-api.ts', () => ({ projectRequest: async () => ({ materials: [] }) }));
const services = vi.hoisted(() => ({
  mode: 'server',
  automation: undefined as unknown,
  repository: { getSession: async () => ({ projectId: 'project' }) },
  workspaces: undefined as unknown,
  harnesses: { entries: async () => [] },
}));
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.mock('../pages/changes/ReviewPage.tsx', () => ({ FileDiff: () => null }));
vi.mock('@tanstack/react-router', () => ({ Link: () => null }));

Element.prototype.getAnimations ??= () => [];

const proposal = (
  input: CreateProposal,
  extra: Partial<HarnessProposal> = {},
): HarnessProposal => ({
  ...input,
  proposalId: 'proposal_1',
  sessionId: 'session',
  createdAt: '2026-12-06T00:00:00Z',
  baseContentHash: null,
  baseRevision: null,
  text: 'Keep tests green.\n',
  diff: '--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -0,0 +1,1 @@\n+Keep tests green.\n',
  alreadyPresent: false,
  status: 'draft',
  resultRevision: null,
  ...extra,
});

const context: ProposalContext = {
  sessionId: 'session',
  source: { kind: 'intervention', runId: 'run_1', directiveId: 'directive_1' },
  runNumber: 2,
  roleName: 'Writer',
  verbatim: true,
  role: { id: 'writer', skills: [] },
  team: { corralId: 'crew_1', name: 'Docs crew', revision: 3 },
};

const evalContext: EvalContext = {
  sessionId: 'session',
  runId: 'run_1',
  runNumber: 2,
  stepId: 'write',
  stepName: 'Write',
  name: 'Keeps tests green',
  whatWentWrong: 'The writer skipped the tests.',
  passesWhen: 'The tests run before the answer.',
};

let worktree: unknown;
beforeEach(() => {
  worktree = { removedAt: null, missing: false };
  services.workspaces = {
    worktree: async () => worktree,
    runSnapshots: async () => [{ runId: 'run_1', phase: 'start', tree: 'c'.repeat(40) }],
  };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

function Harness({ from }: { from: ProposalContext }) {
  const proposals = useHarnessProposal();
  const evals = useRegressionEval(() => 0);
  return (
    <>
      <button type="button" onClick={() => proposals.begin(async () => from)}>
        propose
      </button>
      <button type="button" onClick={() => evals.begin(async () => evalContext)}>
        eval
      </button>
      {proposals.dialog}
      {evals.dialog}
    </>
  );
}

async function open(
  automation: Partial<ProjectAutomationClient>,
  which: string,
  from: ProposalContext | null = context,
) {
  services.automation = {
    sharedConfig: async () => ({ state: 'absent', trustedItems: [] }),
    ...automation,
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  await act(async () => {
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        {from ? <Harness from={from} /> : <ProjectMaterials projectId="project" />}
      </IntlProvider>,
    );
  });
  if (which) await act(async () => button(which)?.click());
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === name,
  );

it('drafts for the first open target, says past runs are untouched, and retries apply with one request id', async () => {
  const createHarnessProposal = vi.fn(async (_session: string, input: CreateProposal) =>
    proposal(input),
  );
  const applyHarnessProposal = vi
    .fn()
    .mockRejectedValueOnce(new ApiError(503, 'UNKNOWN', 'lost'))
    .mockImplementation(async () =>
      proposal(
        { source: context.source, target: { kind: 'crew', corralId: 'crew_1', roleId: 'writer' } },
        { status: 'applied', resultRevision: 4 },
      ),
    );
  await open({ createHarnessProposal, applyHarnessProposal }, 'propose');
  expect(createHarnessProposal).toHaveBeenCalledWith('session', {
    source: context.source,
    target: { kind: 'crew', corralId: 'crew_1', roleId: 'writer' },
  });
  expect(document.querySelector('[data-proposal-fact]')?.textContent).toBe(
    messages.Proposals.untouched,
  );
  expect(document.querySelector('[data-origin="yours"]')?.textContent).toBe(
    messages.Proposals.origin.yours,
  );
  await act(async () => button(messages.Proposals.applyLibrary)?.click());
  expect(document.body.textContent).toContain('lost');
  await act(async () => button(messages.Proposals.applyLibrary)?.click());
  const ids = applyHarnessProposal.mock.calls.map((call) => call[2]);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(document.body.textContent).toContain('Saved as revision 4 of Docs crew.');
});

it('stops applying a stale draft until it is drafted again', async () => {
  const createHarnessProposal = vi.fn(async (_session: string, input: CreateProposal) =>
    proposal(input),
  );
  await open(
    {
      createHarnessProposal,
      applyHarnessProposal: async () => {
        throw new ApiError(409, 'REVISION_CONFLICT', 'changed');
      },
    },
    'propose',
  );
  await act(async () => button(messages.Proposals.applyLibrary)?.click());
  expect(document.body.textContent).toContain(messages.Proposals.stale);
  expect(button(messages.Proposals.applyLibrary)?.disabled).toBe(true);
  await act(async () => button(messages.Proposals.redraft)?.click());
  expect(createHarnessProposal).toHaveBeenCalledTimes(2);
  expect(button(messages.Proposals.applyLibrary)?.disabled).toBe(false);
});

it('keeps a Crew from shared config read-only and drafts nothing when no target is open', async () => {
  worktree = null;
  const createHarnessProposal = vi.fn();
  await open(
    {
      createHarnessProposal,
      sharedConfig: async () =>
        ({
          state: 'trusted',
          trustedItems: [{ kind: 'crew', path: 'crews/docs.json', definition: { id: 'crew_1' } }],
        }) as never,
    },
    'propose',
  );
  const target = messages.Proposals.targets.role
    .replace('{role}', 'Writer')
    .replace('{crew}', 'Docs crew');
  expect(document.body.textContent).toContain(
    messages.Proposals.sharedTarget.replace('{target}', target),
  );
  expect(createHarnessProposal).not.toHaveBeenCalled();
  expect(button(messages.Proposals.applyLibrary)?.disabled).toBe(true);
});

it('says when the text is already there and does not offer to apply it', async () => {
  await open(
    {
      createHarnessProposal: async (_session, input) =>
        proposal(input, { alreadyPresent: true, diff: '' }),
    },
    'propose',
    { ...context, team: null },
  );
  expect(document.body.textContent).toContain(
    messages.Proposals.same.replace('{target}', 'AGENTS.md · worktree'),
  );
  expect(button(messages.Proposals.applyWorktree)?.disabled).toBe(true);
});

it("targets a shared skill's file in the worktree, never a Crew file", async () => {
  const createHarnessProposal = vi.fn(async (_session: string, input: CreateProposal) =>
    proposal(input),
  );
  const applyHarnessProposal = vi.fn(async () =>
    proposal(
      {
        source: context.source,
        target: { kind: 'worktree', path: '.corral/skills/review/SKILL.md' },
      },
      { status: 'applied' },
    ),
  );
  await open(
    {
      createHarnessProposal,
      applyHarnessProposal,
      dismissHarnessProposal: vi.fn(async () => proposal({ source: context.source } as never)),
      sharedConfig: async () =>
        ({
          state: 'trusted',
          items: [
            { kind: 'crew', path: 'crews/docs.json', definition: { id: 'crew_other' } },
            { kind: 'skill', path: 'skills/review/SKILL.md', name: 'review', content: '' },
          ],
          trustedItems: [],
        }) as never,
    },
    'propose',
    { ...context, team: null },
  );
  await act(async () => document.querySelector<HTMLElement>('[role="combobox"]')?.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((option) => option.textContent?.trim())).toEqual([
    'AGENTS.md · worktree',
    '.corral/skills/review/SKILL.md · worktree',
  ]);
  await act(async () => options[1]?.click());
  expect(createHarnessProposal).toHaveBeenLastCalledWith('session', {
    source: context.source,
    target: { kind: 'worktree', path: '.corral/skills/review/SKILL.md' },
  });
  await act(async () => button(messages.Proposals.applyWorktree)?.click());
  expect(applyHarnessProposal).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain(
    messages.Proposals.applied.worktree.replace('{path}', '.corral/skills/review/SKILL.md'),
  );
});

it('saves a regression eval that has not been run', async () => {
  const createRegressionEval = vi.fn(
    async (
      sessionId: string,
      input: Parameters<ProjectAutomationClient['createRegressionEval']>[1],
    ) =>
      ({
        ...input,
        schemaVersion: 1,
        source: { ...input.source, sessionId },
        status: 'not_run',
        createdAt: '2026-12-06T00:00:00Z',
      }) as RegressionEval,
  );
  await open({ createRegressionEval }, 'eval');
  const wrong = document.querySelector<HTMLElement>(
    `section[aria-label="${messages.Evals.wrong}"]`,
  );
  expect(wrong?.textContent).toBe(evalContext.whatWentWrong);
  expect(wrong?.tabIndex).toBe(0);
  await act(async () => button(messages.Evals.save)?.click());
  expect(createRegressionEval).toHaveBeenCalledWith('session', {
    id: 'keeps-tests-green',
    name: 'Keeps tests green',
    source: { runId: 'run_1', stepId: 'write', baseTree: 'c'.repeat(40) },
    whatWentWrong: evalContext.whatWentWrong,
    passesWhen: evalContext.passesWhen,
  });
  const saved = document.querySelector('[data-eval-saved]');
  expect(saved?.textContent).toContain('.corral/evals/keeps-tests-green.json');
  expect(saved?.querySelector('[data-eval-status="not_run"]')?.textContent).toBe(
    messages.ProofBrief.checks.verdict.not_run,
  );
});

it('shows recurring evidence, restores a dismissed check and opens its editable worktree draft', async () => {
  let candidate: ExperienceCandidate = {
    candidateId: 'experience_test',
    commandId: 'test',
    name: 'Unit tests',
    recoveryCount: 2,
    disconfirmCount: 1,
    dismissed: false,
    evidence: ['first', 'second', 'third'].map((sessionId, index) => ({
      sessionId,
      failure: { runId: 'run_' + index, verificationId: 'failed_' + index },
      recovery: index === 2 ? null : { runId: 'run_' + index, verificationId: 'passed_' + index },
      programs: ['pnpm'],
    })),
  };
  const createHarnessProposal = vi.fn(async (_session: string, input: CreateProposal) =>
    proposal(input),
  );
  await open(
    {
      listExperienceCandidates: async (_project, includeDismissed) =>
        candidate.dismissed && !includeDismissed ? [] : [candidate],
      dismissExperienceCandidate: async () => (candidate = { ...candidate, dismissed: true }),
      restoreExperienceCandidate: async () => (candidate = { ...candidate, dismissed: false }),
      createHarnessProposal,
    },
    '',
    null,
  );
  expect(button('Propose an update')).toBeDefined();
  expect(document.body.textContent).toContain('Unit tests');
  expect(document.body.textContent).toContain('2 recoveries');
  expect(document.body.textContent).toContain('1 disconfirmation');
  expect(document.body.textContent).toContain('passed_1');
  expect(document.body.textContent).toContain('failed_2');
  await act(async () => button('Dismiss')?.click());
  expect(button('Propose an update')).toBeUndefined();
  const dismissed = button('Restore')?.closest('details');
  expect(dismissed?.open).toBe(false);
  await act(async () => dismissed?.querySelector('summary')?.click());
  await act(async () => button('Restore')?.click());
  await act(async () => button('Propose an update')?.click());
  expect(createHarnessProposal).toHaveBeenCalledWith('second', {
    source: { kind: 'experience', candidateId: 'experience_test', runId: 'run_1' },
    target: { kind: 'worktree', path: 'AGENTS.md' },
  });
  await act(async () => button(messages.Proposals.editDraft)?.click());
  expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe(
    'Keep tests green.\n',
  );
});
