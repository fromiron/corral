// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDraft, writeDraft } from './sessionDraft.ts';

const fixture = vi.hoisted(() => ({ services: {} as any }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useTranslations: () =>
    Object.assign(
      (key: string, values?: { detail?: string; command?: string }) =>
        key === 'checksUnconfirmed'
          ? values?.detail
          : key === 'commandMissing'
            ? values?.command
            : key,
      { has: () => true },
    ),
  useFormatter: () => ({ dateTime: () => 'time' }),
}));
vi.mock('./useSessionAge.ts', () => ({ useSessionAge: () => (iso: string) => iso }));
vi.mock('./useModels.ts', () => ({ useModelProfiles: () => null }));
vi.mock('./AutoModelMenu.tsx', () => ({
  AutoModelMenu: ({ onChange, missingName }: any) => (
    <button type="button" onClick={() => onChange({ modelProfile: 'model-b' })}>
      {missingName ? 'switchOutrider' : 'switchPrimary'}
    </button>
  ),
}));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params }: any) => (
    <a href={`${to}:${Object.values(params).join('/')}`}>{children}</a>
  ),
}));
vi.mock('@corral/react/components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@corral/react/components')>()),
  fontWeights: { normal: '', semibold: '', bold: '' },
  Switch: ({ label, checked, onToggle, disabled }: any) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
    >
      {label}
    </button>
  ),
  Input: (props: any) => <input {...props} />,
  Textarea: (props: any) => <textarea {...props} />,
  Button: ({ children, variant: _v, size: _s, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  Select: ({ label, value, options, onValueChange, ...props }: any) => (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
      {...props}
    >
      {options.map((o: any) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
const { HandoffList, MeetingHandoffLinks } = await import('./MeetingHandoff.tsx');
const { useMeetingHandoffs } = await import('./meetingHandoffs.ts');
function MeetingSide({ meeting }: { meeting: MeetingView }) {
  return (
    <HandoffList sessionId="meeting" handoffs={useMeetingHandoffs('meeting')} meeting={meeting} />
  );
}
// jsdom does not scroll; a form that opens asks to be brought into view.
Element.prototype.scrollIntoView ??= () => {};
const receipt = {
  commandId: 'h',
  startCommandId: 's',
  sourceSessionId: 'meeting',
  decisionVersionId: 'v1',
  targetSessionId: 'work',
  entryId: 'e',
  action: 'draft',
  execution: { choice: { modelProfile: 'model-a' } },
  mode: 'mock',
  brief: 'Do work',
  state: 'drafted',
  detail: null,
  runId: null,
  createdAt: '2026-12-23T00:00:00.000Z',
  result: null,
} as MeetingHandoffReceipt;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0)) await f();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

it('clears a handoff read failure after reconnect without clearing a failed command', async () => {
  const f = await mount({ ...receipt, state: 'starting' });
  f.api.list.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await act(async () => window.dispatchEvent(new Event('corral:meeting-handoffs-changed')));
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('unreachable');
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  f.api.cancel.mockRejectedValueOnce(
    new ApiError(409, 'TARGET_TERMINAL', 'handoff h is already started'),
  );
  await act(async () => f.button('cancel').click());
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('ended');
  expect(f.container.textContent).not.toMatch(/Failed to fetch|handoff h/);
});

it('leaves an expired connection to the one notice above, and repeats no code beside the history', async () => {
  const f = await mount({ ...receipt, state: 'starting' });
  f.api.list.mockRejectedValueOnce(new ApiError(401, 'SESSION_INVALID', 'SESSION_INVALID'));
  await act(async () => window.dispatchEvent(new Event('corral:meeting-handoffs-changed')));
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.container.textContent).not.toContain('SESSION_INVALID');
});

async function mount(
  savedReceipts: MeetingHandoffReceipt | MeetingHandoffReceipt[] = receipt,
  source = false,
  meeting?: MeetingView,
  workspaces?: object,
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.matchMedia ??= (() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  vi.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000000');
  const api = {
    send: vi.fn(async (_id: string, _request: any) => ({ handoff: receipt })),
    receipt: vi.fn(async () => ({ handoff: null as MeetingHandoffReceipt | null })),
    list: vi.fn(async () => ({ handoffs: [savedReceipts].flat() })),
    cancel: vi.fn(),
    start: vi.fn(async () => ({ handoff: receipt })),
    rediscuss: vi.fn(async () => ({ ok: true })),
  };
  fixture.services = {
    mode: 'server',
    live: false,
    meetingHandoffs: api,
    workspaces,
    repository: {
      list: vi.fn(async () => []),
      listSessions: vi.fn(async () => [
        { sessionId: 'work', title: 'Work', projectId: 'project', archivedAt: null },
        {
          sessionId: 'meeting2',
          title: 'Other meeting',
          projectId: 'project',
          archivedAt: null,
          meeting: {},
        },
        { sessionId: 'archived', title: 'Archived', projectId: 'project', archivedAt: 'date' },
        { sessionId: 'foreign', title: 'Other project', projectId: 'foreign', archivedAt: null },
      ]),
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        {meeting ? (
          <MeetingSide meeting={meeting} />
        ) : (
          <MeetingHandoffLinks sessionId={source ? 'meeting' : 'work'} />
        )}
      </IntlProvider>,
    ),
  );
  cleanup.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const named = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  return { api, container, button, named };
}
it('a work session links back to its source meeting and decision', async () => {
  const f = await mount();
  expect(f.container.querySelector('a')?.getAttribute('href')).toContain('meeting');
  await act(async () => f.named('details').click());
  expect(f.container.textContent).toContain('v1');
});

it('shows preparation in the target with cancellation available and no second start', async () => {
  const f = await mount({ ...receipt, state: 'starting', preparingCopy: true });
  expect(f.container.textContent).toContain('preparingCopy');
  expect(f.button('retry')).toBeUndefined();
  await act(async () => f.button('cancel').click());
  expect(f.api.cancel).toHaveBeenCalledWith('meeting', 'h');
});

it.each(['worktree_failed', 'setup_failed'] as const)(
  '%s says what happened and offers the start as the one action',
  async (reason) => {
    const f = await mount({ ...receipt, state: 'drafted', reason, detail: 'Server words' });
    expect(f.container.textContent).toContain(`reason.${reason}`);
    expect(f.container.textContent).not.toContain('Server words');
    expect(f.button('cancel')).toBeUndefined();
    f.api.receipt.mockResolvedValue({ handoff: receipt });
    await act(async () => f.button('start').click());
    expect(f.api.start).toHaveBeenCalledOnce();
  },
);

it('asks again about an unconfirmed cancellation without offering to start or cancel anew', async () => {
  const f = await mount({ ...receipt, state: 'uncertain', reason: 'cancelling' });
  expect(f.container.textContent).toContain('reason.cancelling');
  expect(f.container.textContent).not.toContain('state.uncertain');
  expect(f.button('cancel')).toBeUndefined();
  await act(async () => f.button('retry').click());
  expect(f.api.cancel).toHaveBeenCalledWith('meeting', 'h');
  expect(f.api.start).not.toHaveBeenCalled();
});

it('starting a saved handoff checks its receipt and keeps the target draft', async () => {
  writeDraft('work', 'Still editing');
  const f = await mount();
  f.api.receipt.mockResolvedValue({ handoff: receipt });
  await act(async () => f.button('start').click());
  expect(f.api.receipt).toHaveBeenCalledWith('meeting', 'h');
  expect(f.api.start).toHaveBeenCalledWith(
    'meeting',
    'h',
    expect.objectContaining({ targetHasDraft: true }),
  );
  expect(readDraft('work')).toBe('Still editing');
});
it.each(['paused', 'awaiting_user'] as const)(
  '%s handoff runs still expose cancellation',
  async (status) => {
    const f = await mount({
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: { runId: 'run1', repairCount: 0, phase: 'working', status, artifactVersionId: null },
    });
    await act(async () => f.button('cancel').click());
    expect(f.api.cancel).toHaveBeenCalledWith('meeting', 'h');
  },
);

it('links to the correction and offers cancellation while the result is awaiting adoption', async () => {
  const f = await mount(
    {
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: {
        runId: 'run2',
        repairCount: 1,
        phase: 'awaiting_approval',
        status: 'succeeded',
        artifactVersionId: 'artifact_2',
      },
    },
    true,
  );
  await act(async () => f.named('more').click());
  expect(document.querySelectorAll('a[href$=":run2"]')).toHaveLength(2);
  expect(f.container.textContent).toContain('awaiting_approval');
  expect(f.button('rediscuss')).toBeUndefined();
  await act(async () => f.button('cancel').click());
  expect(f.api.cancel).toHaveBeenCalledWith('meeting', 'h');
});

it('a failed result without an artifact can be explicitly discussed again', async () => {
  const f = await mount(
    {
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: {
        runId: 'run1',
        repairCount: 0,
        phase: 'failed',
        status: 'failed',
        artifactVersionId: null,
      },
    },
    true,
  );
  await act(async () => f.button('rediscuss').click());
  expect(f.api.rediscuss).toHaveBeenCalledWith(
    'meeting',
    'h',
    expect.objectContaining({ mode: 'mock', commandId: expect.stringMatching(/^cmd_/) }),
  );
});
it('asks the one who raised a criterion, and repeats the same command after a lost reply', async () => {
  const person = (participantId: string, name: string) => ({ participantId, name, prompt: '' });
  const f = await mount(
    {
      ...receipt,
      state: 'started',
      runId: 'run1',
      criteria: ['Keeps the draft'],
      criteriaItemMap: [
        {
          position: 1,
          itemId: 'i1',
          sourceRefs: [{ roundId: 'round_1', participantId: 'p2' }],
        },
      ],
      result: {
        runId: 'run1',
        repairCount: 0,
        phase: 'completed',
        status: 'succeeded',
        artifactVersionId: null,
      },
    },
    true,
    {
      config: { participants: [person('p1', 'Moa'), person('p2', 'Loop')] },
      decisions: [],
    } as unknown as MeetingView,
  );
  const asks = () =>
    [...f.container.querySelectorAll('button')].filter((b) => b.textContent?.includes('askAgain'));
  expect(asks()).toHaveLength(1);
  // A participant without a face of its own has here the face it has in its meeting.
  expect(asks()[0]?.querySelector('[data-bot-face]')).not.toBeNull();
  f.api.rediscuss.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => asks()[0]?.click());
  await act(async () => asks()[0]?.click());
  const calls = f.api.rediscuss.mock.calls as unknown as [string, string, object][];
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[2]).toMatchObject({ ask: { participantId: 'p2', question: 'askQuestion' } });
  expect(calls[1]).toEqual(calls[0]);
});
describe('what became of a handoff', () => {
  const ended = (change: Partial<MeetingHandoffReceipt> = {}) =>
    ({
      ...receipt,
      state: 'started',
      runId: 'run1',
      targetTitle: 'Payment fixes',
      result: {
        runId: 'run1',
        repairCount: 0,
        phase: 'completed',
        status: 'succeeded',
        artifactVersionId: null,
      },
      ...change,
    }) as MeetingHandoffReceipt;
  const meeting = {
    config: { participants: [] },
    decisions: [
      {
        versionId: 'v1',
        content: {
          goal: 'No double orders',
          scope: [],
          excludedScope: [],
          acceptanceCriteria: [],
          remainingDissent: [],
          evidence: [],
          risks: [],
          actions: [],
          rejectedAlternatives: [],
        },
      },
    ],
  } as unknown as MeetingView;
  const check = (change: object = {}) => ({
    name: 'unit',
    verificationId: 'verification_1',
    commandId: 'unit',
    state: 'completed',
    verdict: 'pass',
    matchesFinalTree: true,
    ...change,
  });
  const evidence = ({
    checks = [check()],
    checkQueue = [] as object[],
    stale = false,
    worktree = { missing: false, removedAt: null } as object | null,
  } = {}) => {
    const passed = checks.filter((item) => item.verdict === 'pass').length;
    const evaluatedTotal = checks.filter(
      (item) => item.verdict !== 'not_evaluated' && !('advisory' in item && item.advisory),
    ).length;
    return {
      runResultBundle: vi.fn(async () => ({
        verdict: {
          checks: evaluatedTotal
            ? { kind: 'evaluated', passed, evaluatedTotal, unconfiguredSiblings: 0 }
            : { kind: checks.length ? 'not_run' : 'unconfigured' },
        },
        checks,
        checkQueue,
      })),
      verifications: vi.fn(async () => checks.map((item) => ({ ...item, stale }))),
      worktree: vi.fn(async () => worktree),
    };
  };
  const show = async (receipts: MeetingHandoffReceipt[], workspaces = evidence()) => {
    const f = await mount(receipts, true, meeting, workspaces);
    const said = [...f.container.querySelectorAll('[data-handoff]')].map((row) =>
      [...row.querySelectorAll('[data-outcome]')]
        .filter((word) => word.getAttribute('data-outcome') !== 'age')
        .map((word) => word.textContent),
    );
    return { ...f, workspaces, said };
  };

  it('keeps two handoffs of one decision apart by where they went', async () => {
    const f = await show([
      ended(),
      ended({ commandId: 'h2', targetSessionId: 'work2', targetTitle: 'Second try' }),
    ]);
    expect(f.said).toEqual([
      ['completed', 'checksPassed'],
      ['completed', 'checksPassed'],
    ]);
    expect([...f.container.querySelectorAll('a')].map((link) => link.textContent)).toEqual([
      'Payment fixes',
      'Second try',
    ]);
  });

  it('names the decision only where the record mixes several', async () => {
    const f = await show([ended(), ended({ commandId: 'h2', decisionVersionId: 'v0' })]);
    expect(f.said).toEqual([
      ['No double orders', 'completed', 'checksPassed'],
      ['completed', 'checksPassed'],
    ]);
  });

  it('gives the reason a handoff did not start in the language of the screen', async () => {
    const stopped = ended({ state: 'refused', runId: null, result: null, detail: 'Server words' });
    const f = await show([
      { ...stopped, state: 'drafted', reason: 'active_run' },
      { ...stopped, commandId: 'h2', reason: 'REPOSITORY_TRUST_REQUIRED' },
    ]);
    expect(f.container.textContent).toContain('reason.active_run');
    expect(f.container.textContent).not.toContain('Server words');
  });

  it('says that files changed after checks that had passed', async () => {
    const f = await show([ended()], evidence({ stale: true }));
    expect(f.said[0]).toEqual(['completed', 'checksPassed', 'filesChanged']);
  });

  it('notices an edit after opening a completed handoff', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    cleanup.push(async () => {
      vi.useRealTimers();
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const f = await show([ended()]);
    expect(f.container.textContent).not.toContain('filesChanged');
    f.workspaces.verifications.mockResolvedValue([{ ...check(), stale: true }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(f.container.textContent).toContain('filesChanged');
  });

  it('notices a pass after an advisory-only result without polling an empty handoff', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    cleanup.push(async () => {
      vi.useRealTimers();
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const empty = await show([ended()], evidence({ checks: [] }));
    const f = await show(
      [ended()],
      evidence({ checks: [check({ verdict: 'fail', advisory: 'already_failing' })] }),
    );
    expect(f.said[0]).toContain('checksAlreadyFailing: unit');
    f.workspaces.runResultBundle.mockImplementation(evidence().runResultBundle);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(empty.workspaces.runResultBundle).toHaveBeenCalledOnce();
    expect(f.container.textContent).toContain('checksPassed');
    expect(f.container.textContent).not.toContain('checksAlreadyFailing');
    expect(f.workspaces.runResultBundle).toHaveBeenCalledTimes(2);
  });

  it('does not call the files changed when there is no working copy to compare', async () => {
    for (const worktree of [null, { missing: true, removedAt: null }]) {
      const f = await show([ended()], evidence({ stale: true, worktree }));
      expect(f.said[0]).toEqual(['completed', 'checksPassed', 'filesUnknown']);
    }
  });

  it('names the failing checks and says when nothing was checked', async () => {
    const failing = [
      check(),
      ...['e2e', 'lint', 'types', 'build'].map((name) =>
        check({ commandId: name, name, verdict: 'fail' }),
      ),
    ];
    expect((await show([ended()], evidence({ checks: failing }))).said[0]).toContain(
      'checksFailed: e2e, lint, types +1',
    );
    expect((await show([ended()], evidence({ checks: [] }))).said[0]).toContain('checksNone');
  });

  it('shows a queue-only start failure alongside a pass and an existing failure without treating it as a failed check', async () => {
    const checks = [
      check(),
      check({ commandId: 'lint', name: 'Lint', verdict: 'fail', advisory: 'already_failing' }),
    ];
    const checkQueue = [
      { commandId: 'smoke', name: 'Smoke', state: 'skipped', reason: 'start_failed' },
    ];
    const f = await show([ended()], evidence({ checks, checkQueue }));
    expect(f.said[0]).toEqual([
      'completed',
      'checksPassed',
      'checksAlreadyFailing: Lint',
      'Smoke: reason.start_failed',
    ]);
    await act(async () => f.named('details').click());
    expect([...f.container.querySelectorAll('li li')].map((row) => row.textContent)).toEqual([
      'unitpass',
      'LintchecksAlreadyFailing',
      'Smokereason.start_failed',
    ]);
  });

  it('names the command that a check could not find, instead of saying nothing was checked', async () => {
    const checkQueue = [
      {
        commandId: 'unit',
        name: 'Unit',
        state: 'skipped',
        reason: 'command_not_found',
        missingCommand: 'pnpm',
      },
    ];
    expect((await show([ended()], evidence({ checks: [], checkQueue }))).said[0]).toEqual([
      'completed',
      'Unit: pnpm',
    ]);
    const other = check({ commandId: 'lint', name: 'lint' });
    expect((await show([ended()], evidence({ checks: [other], checkQueue }))).said[0]).toEqual([
      'completed',
      'checksPassed',
      'Unit: pnpm',
    ]);
  });

  it('keeps a check that failed before the work apart from what the work failed', async () => {
    const failed = (name: string, advisory?: string) =>
      check({ commandId: name, name, verificationId: name, verdict: 'fail', advisory });
    const before = failed('lint', 'already_failing');
    const f = await show([ended()], evidence({ checks: [check(), before] }));
    expect(f.said[0]).toEqual(['completed', 'checksPassed', 'checksAlreadyFailing: lint']);
    expect(f.container.querySelector('[data-outcome].text-warning')).toBeNull();
    await act(async () => f.named('details').click());
    const listed = [...f.container.querySelectorAll('li li')].map((row) => row.textContent);
    expect(listed).toEqual(['unitpass', 'lintchecksAlreadyFailing']);

    expect(
      (
        await show(
          [ended()],
          evidence({ checks: [failed('unit'), before, check({ commandId: 'e2e' })] }),
        )
      ).said[0],
    ).toEqual(['completed', 'checksFailed: unit', 'checksAlreadyFailing: lint']);
    expect((await show([ended()], evidence({ checks: [before] }))).said[0]).toEqual([
      'completed',
      'checksAlreadyFailing: lint',
    ]);
  });

  it('names a dropped check in the summary and details until it runs on the final files', async () => {
    const skipped = { state: 'skipped', reason: 'untrusted_content', attempts: 0 };
    const checkQueue = [
      { ...skipped, commandId: 'lint', name: 'Lint scripts', advisory: 'unavailable' },
      { ...skipped, commandId: 'other', name: 'Not selected' },
    ];
    const f = await show([ended()], evidence({ checkQueue }));
    expect(f.said[0]).toEqual([
      'completed',
      'checksPassed',
      'Lint scripts: reason.untrusted_content +1',
    ]);
    await act(async () => f.named('details').click());
    expect([...f.container.querySelectorAll('li li')].map((row) => row.textContent)).toEqual([
      'unitpass',
      'Lint scriptsreason.untrusted_content',
      'Not selectedreason.untrusted_content',
    ]);
    expect((await show([ended()], evidence({ checks: [], checkQueue }))).said[0]).toEqual([
      'completed',
      'Lint scripts: reason.untrusted_content +1',
    ]);
    const lint = check({ name: 'Lint scripts', commandId: 'lint' });
    expect((await show([ended()], evidence({ checks: [lint], checkQueue }))).said[0]).toEqual([
      'completed',
      'checksPassed',
      'Not selected: reason.untrusted_content',
    ]);
  });

  it('says when it is not known whether a check failed before, or when it could not run', async () => {
    const unknown = check({
      commandId: 'types',
      name: 'types',
      verdict: 'fail',
      advisory: 'baseline_unavailable',
    });
    const stopped = check({
      commandId: 'smoke',
      name: 'smoke',
      state: 'error',
      verdict: 'not_evaluated',
      advisory: 'unavailable',
    });
    const words = async (checkQueue: object[] = []) =>
      (await show([ended()], evidence({ checks: [unknown, stopped], checkQueue }))).said[0];
    expect(await words()).toEqual([
      'completed',
      'checksNoBaseline: types',
      'smoke: reason.unavailable',
    ]);
    const missing = {
      commandId: 'smoke',
      name: 'smoke',
      state: 'skipped',
      reason: 'command_not_found',
      missingCommand: 'pnpm',
    };
    expect(await words([missing])).toEqual(['completed', 'checksNoBaseline: types', 'smoke: pnpm']);
  });

  it('says that the work was fixed again on its own, only when it was', async () => {
    const asked = ended({ requestId: 'request_1' });
    const repaired = ended({
      ...asked,
      result: { ...asked.result!, runId: 'recovered', repairCount: 1 },
    });
    expect((await show([repaired])).said[0]).toEqual([
      'completed',
      'checksPassed',
      'automaticFixes',
    ]);
    expect((await show([asked])).said[0]).toEqual(['completed', 'checksPassed']);
  });

  it('reads no checks for unfinished work or a deleted conversation', async () => {
    const working = ended({
      result: {
        runId: 'run1',
        repairCount: 0,
        phase: 'checking',
        status: 'running',
        artifactVersionId: null,
      },
    });
    const f = await show([working, ended({ commandId: 'h2', targetDeleted: true })]);
    expect(f.workspaces.runResultBundle).not.toHaveBeenCalled();
    expect(f.said).toEqual([['checking'], ['completed']]);
    expect(f.container.querySelectorAll('a')).toHaveLength(1);
  });

  it('keeps the rest of the row when the checks cannot be read', async () => {
    const workspaces = evidence();
    workspaces.runResultBundle.mockRejectedValue(new Error('offline'));
    const f = await show([ended()], workspaces);
    expect(f.said[0]).toEqual(['completed', 'checksUnread']);
    expect(f.button('rediscuss')).toBeDefined();
  });
});
