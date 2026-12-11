// @vitest-environment jsdom
import type { CommandError } from '@corral/contracts';
import {
  type ArtifactVersionView,
  type CorralRecord,
  type ExecutionView,
  emptyProjection,
  type IterationView,
  type RunProjection,
  type RuntimeTransport,
  teamTemplate,
} from '@corral/core';
import { createRunSession } from '@corral/react';
import { act, type ReactNode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { RunDetail, type RunDetailSearch } from './RunPage.tsx';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('../../router.tsx', () => ({ runRoute: {} }));
vi.mock('../../workbench/RunStatusCards.tsx', () => ({
  ExecutionContext: () => null,
  RunStatusCards: () => null,
}));
const routed = vi.hoisted(() => vi.fn());
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to }: { children: ReactNode; to?: string }) => (
    <span data-to={to}>{children}</span>
  ),
  useNavigate: () => routed,
}));
vi.mock('@corral/react/components', async (original) => {
  const module = await original<typeof import('@corral/react/components')>();
  return {
    ...module,
    ApprovalPanel: () => <p data-testid="approval-now">Approval</p>,
    ArtifactViewer: ({ versionId }: { versionId: string }) => (
      <output data-testid="artifact">{versionId}</output>
    ),
  };
});

const cleanup: (() => Promise<void>)[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.getAnimations ??= () => [];
  Element.prototype.scrollIntoView ??= () => {};
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
  routed.mockClear();
});
afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const definition = teamTemplate('build-and-break', 'saved_team', {
  name: 'Build and break',
  brief: 'Make the parser strict.',
  criteria: ['Rejects malformed input.', 'Keeps the old fixtures passing.'],
  roles: {
    build: { name: 'Build', duty: 'Build it.' },
    break: { name: 'Break', duty: 'Break it.' },
    judge: { name: 'Judge', duty: 'Judge it.' },
  },
  labels: en.TeamTemplates.labels,
});
const loop = 'review_loop';
const loopName = en.TeamTemplates.labels.loop;

const files = {
  checkpointId: 'chk',
  manifestHash: 'a'.repeat(64),
  tree: 'b'.repeat(40),
  head: 'c'.repeat(40),
};

function execution(
  executionId: string,
  nodeId: string,
  iterationId: string,
  status: ExecutionView['status'] = 'succeeded',
  attemptNo = 1,
): ExecutionView {
  return {
    executionId,
    nodeId,
    taskId: `task_${executionId}`,
    attemptNo,
    parentExecutionId: null,
    previousExecutionId: null,
    depth: 0,
    iterationId,
    modelProfile: 'model-a',
    configRevision: 0,
    criteriaVersionId: 'crit_1',
    status,
    activity: null,
    waitingOn: null,
    modelCallIds: [],
    error: status === 'failed' ? 'model_error' : null,
  };
}

function artifact(
  artifactVersionId: string,
  name: string,
  version: number,
  authorExecutionId: string,
  contract: ArtifactVersionView['contract'] = 'text',
): ArtifactVersionView {
  return {
    artifactVersionId,
    artifactId: name,
    name,
    version,
    parentVersionId: null,
    contract,
    contentHash: `hash_${artifactVersionId}`,
    byteLength: 20,
    authorExecutionId,
    modelCallId: null,
    contextSnapshotId: null,
    submitted: true,
    configRevision: 0,
    criteriaVersionId: 'crit_1',
    inputArtifactVersionIds: [],
  };
}

interface Round {
  outcome: IterationView['outcome'];
  start?: IterationView['start'];
  verdict?: 'pass' | 'revise';
  issues?: RunProjection['reviews'][string]['issues'];
}

/** A build-and-break Loop: each round the builder drafts, the breaker notes, the judge reviews. */
function loopRun(rounds: Round[], status: RunProjection['status'] = 'succeeded') {
  const projection: RunProjection = {
    ...emptyProjection('run_rounds'),
    corralId: 'saved_team',
    status,
    startedAt: '2026-12-06T09:00:00.000Z',
    endedAt: status === 'succeeded' ? '2026-12-06T09:30:00.000Z' : null,
    currentCriteriaVersionId: 'crit_1',
  };
  projection.loopIterations[loop] = [];
  rounds.forEach((round, index) => {
    const no = index + 1;
    const iterationId = `iter_${no}`;
    projection.loopIterations[loop]?.push(iterationId);
    projection.iterations[iterationId] = {
      iterationId,
      loopNodeId: loop,
      parentIterationId: null,
      no,
      criteriaVersionId: 'crit_1',
      ...(round.start ? { start: round.start } : {}),
      outcome: round.outcome,
    };
    const made: (readonly [string, string, string, ArtifactVersionView['contract']])[] = [
      ['build', `build_${no}`, `draft_${no}`, 'text'],
      ['break', `break_${no}`, `notes_${no}`, 'text'],
      ...(round.verdict ? [['judge', `judge_${no}`, `review_${no}`, 'review'] as const] : []),
    ];
    for (const [nodeId, executionId, versionId, contract] of made) {
      projection.executions[executionId] = execution(executionId, nodeId, iterationId);
      projection.tasks[`task_${executionId}`] = {
        status: 'completed',
        submittedArtifactVersionIds: [versionId],
      } as unknown as RunProjection['tasks'][string];
      projection.executionOrder.push(executionId);
      projection.nodeExecutions[nodeId] = [
        ...(projection.nodeExecutions[nodeId] ?? []),
        executionId,
      ];
      projection.artifacts[versionId] = artifact(
        versionId,
        versionId.split('_')[0] as string,
        no,
        executionId,
        contract,
      );
    }
    if (round.verdict)
      projection.reviews[`review_${no}`] = {
        stale: false,
        newCriteriaVersionId: null,
        reviewVersionId: `review_${no}`,
        targetVersionId: `draft_${no}`,
        criteriaVersionId: 'crit_1',
        verdict: round.verdict,
        issues: round.issues ?? [],
      };
  });
  return projection;
}

async function mount(
  projection: RunProjection,
  {
    locale = 'en',
    preview = async () => ({ eligible: true as const }),
  }: {
    locale?: 'en' | 'ko';
    preview?: (request: {
      forkFrom?: { round?: number };
    }) => Promise<{ eligible: true } | { eligible: false; error: CommandError }>;
  } = {},
) {
  const transport = {
    listRuns: vi.fn(async () => [
      { runId: 'run_earlier', sessionId: 'session_main', startedAt: '2026-12-06T08:00:00.000Z' },
      { runId: 'run_rounds', sessionId: 'session_main', startedAt: '2026-12-06T09:00:00.000Z' },
    ]),
    getSnapshot: async () => ({ projection, seq: 0 }),
    startRun: vi.fn(async () => ({ runId: 'run_fork', sessionId: 'session_branch', receipt: {} })),
  };
  const run = createRunSession(transport as unknown as RuntimeTransport);
  run.setState({ runId: projection.runId, definition, projection, open: async () => {} });
  const record = { corralId: 'saved_team', definition, definitionRevision: 3 } as CorralRecord;
  const workspaces = {
    stepStartForkPreview: vi.fn(preview),
    fileOperations: async () => [],
    verifications: async () => [],
  };
  fixture.services = {
    runFor: () => run,
    retainRun: () => () => {},
    transport,
    repository: { list: async () => [{ corralId: 'saved_team' }], get: async () => record },
    workspaces,
    mode: 'server',
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  function Screen() {
    const [search, setSearch] = useState<RunDetailSearch>({});
    return (
      <RunDetail
        runId={projection.runId}
        search={search}
        setSearch={(patch) => setSearch((current) => ({ ...current, ...patch }))}
      />
    );
  }
  await act(async () =>
    root.render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : en} timeZone="UTC">
        <Screen />
      </IntlProvider>,
    ),
  );
  return { container, run, transport, workspaces, record };
}

const viewTabs = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>('[role="tab"]'),
];
const structureTabs = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>('[role="tablist"]')]
    .find((list) =>
      [en.RunMonitor.structureView, ko.RunMonitor.structureView].includes(
        list.getAttribute('aria-label') ?? '',
      ),
    )
    ?.querySelectorAll('[role="tab"]') ?? [];
const tabs = (container: HTMLElement) =>
  [...structureTabs(container)].map((tab) => {
    const text = tab.textContent ?? '';
    return text.slice(0, text.length / 2);
  });
const tabNamed = (container: HTMLElement, name: string) =>
  viewTabs(container).find((tab) => tab.textContent === `${name}${name}`);
async function openRounds(container: HTMLElement, name = en.LoopRounds.view) {
  const group = viewTabs(container).find((tab) =>
    [en.RunMonitor.structureView, ko.RunMonitor.structureView].some(
      (label) => tab.textContent === label + label,
    ),
  );
  if (group && group.getAttribute('aria-selected') !== 'true') await act(async () => group.click());
  await act(async () => tabNamed(container, name)?.click());
  const view = container.querySelector<HTMLElement>('[data-run-workspace-view="rounds"]');
  if (!view) throw new Error('no rounds view');
  return view;
}
const roundCards = (view: HTMLElement) => [
  ...view.querySelectorAll<HTMLElement>('[data-testid="loop-round"]'),
];
const buttonNamed = (root: ParentNode, name: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === name,
  );
const itemFor = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll<HTMLElement>('li')].findLast((item) =>
    item.textContent?.includes(text),
  );
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
async function forkRows(card: HTMLElement, name = en.RunPage.forkHere) {
  await act(async () => buttonNamed(card, name)?.click());
  await settle();
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}
async function closeMenu() {
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
}

describe('the rounds of a Loop', () => {
  it('has no Rounds view for a run without Loop rounds', async () => {
    const { container } = await mount(loopRun([]));
    expect(tabs(container)).not.toContain(en.LoopRounds.view);
  });

  it('lists each round in order with what failed, what it made, the judge’s findings and what the next round raised again', async () => {
    const projection = loopRun([
      {
        outcome: 'revise',
        verdict: 'revise',
        issues: [
          {
            criterionId: 'c1',
            reason: 'Accepts a trailing comma.',
            severity: 'required',
            evidenceRefs: ['notes_1'],
          },
          {
            criterionId: 'c2',
            reason: 'Old fixture 7 fails.',
            severity: 'advisory',
            evidenceRefs: [],
          },
        ],
      },
      {
        outcome: 'pass',
        verdict: 'pass',
        issues: [
          {
            criterionId: 'c2',
            reason: 'Fixture 7 is still slow.',
            severity: 'advisory',
            evidenceRefs: [],
          },
        ],
      },
    ]);
    projection.executions.build_0 = {
      ...execution('build_0', 'build', 'iter_1', 'failed'),
      taskId: 'task_build_1',
    };
    projection.executionOrder.unshift('build_0');
    projection.nodeExecutions.build?.unshift('build_0');
    const { container } = await mount(projection);
    expect(tabs(container)).toEqual([en.RunMonitor.flow, en.RunMonitor.graph, en.LoopRounds.view]);
    const view = await openRounds(container);
    expect(view.querySelector('h3')?.textContent).toBe(loopName);
    const [first, second] = roundCards(view);
    expect(roundCards(view)).toHaveLength(2);
    expect(first?.querySelector('h4')?.textContent).toBe('Round 1');
    expect(second?.querySelector('h4')?.textContent).toBe('Round 2');
    expect(first?.textContent).toContain(en.Canvas.nodeStatus.loopOutcome.revise);
    expect(second?.textContent).toContain(en.Canvas.nodeStatus.loopOutcome.pass);

    if (!first || !second) throw new Error('rounds missing');
    expect(first.textContent).toContain(en.RunMonitor.failedSteps);
    const failed = buttonNamed(first, 'Build');
    expect(failed).toBeDefined();
    await act(async () => failed?.click());
    expect(container.querySelector('[data-testid="run-side"]')?.hasAttribute('hidden')).toBe(false);

    const view2 = await openRounds(container);
    const [round1] = roundCards(view2);
    if (!round1) throw new Error('round missing');
    expect(round1.textContent).toContain(en.Artifact.verdict.revise);
    expect(itemFor(round1, 'Accepts a trailing comma.')?.textContent).toContain(
      'Not raised in round 2',
    );
    expect(itemFor(round1, 'Old fixture 7 fails.')?.textContent).toContain(
      'Raised again in round 2',
    );
    expect(roundCards(view2)[1]?.textContent).not.toContain('round 3');

    // The ended run keeps only each step's last result: an earlier round's notes are named, not opened.
    expect(round1.textContent).toContain('notes v1');
    expect(buttonNamed(round1, 'notes v1')).toBeUndefined();
    const notes = buttonNamed(roundCards(view2)[1] as HTMLElement, 'notes v2');
    expect(notes).toBeDefined();
    await act(async () => notes?.click());
    expect(container.querySelector('[data-testid="artifact"]')?.textContent).toBe('notes_2');
  });
});

describe('a round waiting on the person', () => {
  it('puts the waiting approval and its time left first, and carries the one Respond there', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-06T10:00:00.000Z'), toFake: ['Date'] });
    const deadline = '2026-12-06T10:05:00.000Z';
    const projection = loopRun(
      [
        { outcome: 'revise', verdict: 'revise' },
        { outcome: null, verdict: 'pass' },
      ],
      'running',
    );
    projection.executions.judge_2 = {
      ...execution('judge_2', 'judge', 'iter_2', 'waiting_approval'),
      waitingOn: {
        kind: 'approval',
        targetIds: ['approval_tool'],
        reasonCode: 'tool_permission',
        since: '2026-12-06T09:59:00.000Z',
        deadline,
        required: true,
      },
    };
    delete projection.reviews.review_2;
    delete projection.artifacts.review_2;
    projection.approvals.approval_tool = {
      approvalId: 'approval_tool',
      kind: 'user_action',
      subjectVersionIds: [],
      criteriaVersionId: null,
      tool: {
        purpose: 'tool',
        executionId: 'judge_2',
        attemptNo: 1,
        toolCallId: 'call_1',
        bodyRef: 'body_1',
        fingerprint: 'f'.repeat(64),
        deadline,
      },
      status: 'pending',
    };
    const { container } = await mount(projection);
    expect(container.querySelector('[data-testid="run-respond"]')).not.toBeNull();

    const view = await openRounds(container);
    const banner = view.querySelector<HTMLElement>('[data-slot="banner"]');
    expect(banner?.textContent).toContain(`${loopName} round 2 · ${en.Approvals.toolHeading}`);
    expect(banner?.textContent).toContain('5:00 left');
    const firstRound = roundCards(view)[0];
    if (!banner || !firstRound) throw new Error('banner or round missing');
    expect(
      banner.compareDocumentPosition(firstRound) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The head says the state only: Respond is said once on the screen, in the banner.
    expect(container.querySelector('[data-testid="run-respond"]')).toBeNull();
    const respond = buttonNamed(banner, 'Respond');
    expect(respond).toBeDefined();
    await act(async () => respond?.click());
    const answer = container.querySelector<HTMLElement>('[data-testid="approval-now"]');
    expect(answer).not.toBeNull();
    expect(answer?.closest('[hidden]')).toBeNull();
  });

  it('says nothing about time left when the approval records no deadline', async () => {
    const projection = loopRun([{ outcome: null }], 'running');
    projection.approvals.approval_break = {
      approvalId: 'approval_break',
      kind: 'breakpoint',
      nodeId: 'judge',
      subjectVersionIds: ['notes_1'],
      criteriaVersionId: 'crit_1',
      status: 'pending',
    };
    const { container } = await mount(projection);
    const banner = (await openRounds(container)).querySelector('[data-slot="banner"]');
    expect(banner?.textContent).toContain(`${loopName} round 1 · Paused before Judge`);
    expect(banner?.textContent).not.toContain('left');
  });
});

describe('forking from a round with the files from then', () => {
  const started = { inputs: [], files };
  const fourRounds = () =>
    loopRun([
      { outcome: 'revise', start: started, verdict: 'revise' },
      { outcome: 'revise', start: started, verdict: 'revise' },
      { outcome: 'revise', start: { ...started, outsideForkScope: true }, verdict: 'revise' },
      { outcome: 'pass', verdict: 'pass' },
    ]);
  const refusal =
    (forkReason: NonNullable<CommandError['forkReason']>) =>
    async (request: { forkFrom?: { round?: number } }) =>
      request.forkFrom?.round === 1
        ? { eligible: true as const }
        : {
            eligible: false as const,
            error: { code: 'TARGET_NOT_FOUND' as const, forkReason, message: 'refused' },
          };

  it.each(['files_unavailable', 'input_unavailable', 'round_start_missing'] as const)(
    'asks first, says why a round cannot fork (%s), and offers nothing where no round start is recorded',
    async (reason) => {
      const { container, workspaces, transport } = await mount(fourRounds(), {
        preview: refusal(reason),
      });
      const view = await openRounds(container);
      const cards = roundCards(view);
      expect(cards.map((card) => !!buttonNamed(card, en.RunPage.forkHere))).toEqual([
        true,
        true,
        false,
        false,
      ]);

      const second = await forkRows(cards[1] as HTMLElement);
      const refused = second.find((row) =>
        row.textContent?.startsWith('Fork from Round 2 (files from then)'),
      );
      expect(refused?.getAttribute('aria-disabled')).toBe('true');
      expect(refused?.textContent).toContain(en.LoopRounds.fork[reason]);
      await act(async () => refused?.click());
      expect(transport.startRun).not.toHaveBeenCalled();
      expect(workspaces.stepStartForkPreview).toHaveBeenLastCalledWith(
        expect.objectContaining({
          corralId: 'saved_team',
          definitionRevision: 3,
          sessionId: 'session_main',
          forkFrom: {
            runId: 'run_rounds',
            nodeId: loop,
            round: 2,
            files: 'step_start',
            title: 'Again from round 2 of Review loop (run #2)',
          },
        }),
      );
      await closeMenu();
    },
  );

  it('starts the round at the revision its preview checked even if the saved team is edited before the click', async () => {
    const { container, transport, workspaces, record } = await mount(fourRounds(), {
      preview: refusal('files_unavailable'),
    });
    const view = await openRounds(container);
    const rows = await forkRows(roundCards(view)[0] as HTMLElement);
    const fork = rows.find((row) =>
      row.textContent?.startsWith('Fork from Round 1 (files from then)'),
    );
    expect(fork?.getAttribute('aria-disabled')).not.toBe('true');
    expect(fork?.textContent).toContain(en.LoopRounds.fork.detail);
    expect(rows.some((row) => row.textContent?.startsWith(en.RunPage.forkEdit.label))).toBe(true);
    record.definitionRevision++;
    await act(async () => fork?.click());
    expect(transport.startRun.mock.calls[0]).toEqual(workspaces.stepStartForkPreview.mock.calls[0]);
    expect(transport.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        corralId: 'saved_team',
        definitionRevision: 3,
        sessionId: 'session_main',
        forkFrom: {
          runId: 'run_rounds',
          nodeId: loop,
          round: 1,
          files: 'step_start',
          title: 'Again from round 1 of Review loop (run #2)',
        },
      }),
    );
    expect(routed).toHaveBeenLastCalledWith({
      to: '/sessions/$sessionId',
      params: { sessionId: 'session_branch' },
      search: { panel: 'run', run: 'run_fork' },
    });
  });

  it('names the round menu and its reasons in Korean', async () => {
    const { container } = await mount(fourRounds(), {
      locale: 'ko',
      preview: refusal('input_unavailable'),
    });
    const view = await openRounds(container, ko.LoopRounds.view);
    const rows = await forkRows(roundCards(view)[1] as HTMLElement, ko.RunPage.forkHere);
    const row = rows.find((item) =>
      item.textContent?.startsWith('2회차에서 갈라 실행 (그때 파일로)'),
    );
    expect(row?.textContent).toContain('이 회차가 받은 직전 회차 결과가 남아 있지 않습니다');
    await closeMenu();
  });

  it('heads a run forked from a round with that round and the way to compare', async () => {
    const projection = loopRun([{ outcome: 'pass', verdict: 'pass' }]);
    projection.forkedFrom = {
      runId: 'run_origin',
      nodeId: loop,
      round: 2,
      carried: [],
      files: { checkpointId: 'chk', tree: files.tree },
    };
    const { container } = await mount(projection);
    const origin = container.querySelector('[data-testid="run-fork-origin"]');
    expect(origin?.textContent).toContain(
      'Forked at round 2 of Review loop, with the files from then',
    );
    expect(origin?.textContent).toContain(en.RunPage.compareOrigin);
  });
});
