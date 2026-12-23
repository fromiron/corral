// @vitest-environment jsdom

import { ApiError } from '@corral/client';
import {
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  type MeetingView,
} from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDraft, writeDraft } from './sessionDraft.ts';

const fixture = vi.hoisted(() => ({ services: {} as any }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', async (original) => ({
  ...(await original<typeof import('use-intl')>()),
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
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
const { MeetingHandoff, MeetingHandoffLinks } = await import('./MeetingHandoff.tsx');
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
  const f = await mount(true, { ...receipt, state: 'starting' });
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
  const f = await mount(true, { ...receipt, state: 'starting' });
  f.api.list.mockRejectedValueOnce(new ApiError(401, 'SESSION_INVALID', 'SESSION_INVALID'));
  await act(async () => window.dispatchEvent(new Event('corral:meeting-handoffs-changed')));
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.container.textContent).not.toContain('SESSION_INVALID');
});

it('a handoff that started closes its form and keeps the way to the conversation it started', async () => {
  const f = await mount();
  f.api.send.mockResolvedValueOnce({ handoff: { ...receipt, action: 'start', state: 'started' } });
  await act(async () => f.button('open').click());
  await act(async () => f.button('start').click());
  expect(f.button('open').getAttribute('aria-expanded')).toBe('false');
  expect(f.button('start')).toBeUndefined();
  expect(f.container.querySelector('[role="status"] a')?.getAttribute('href')).toBe(
    '/sessions/$sessionId:work',
  );
});
async function mount(
  links = false,
  savedReceipts: MeetingHandoffReceipt | MeetingHandoffReceipt[] = receipt,
  source = false,
  onClose?: () => void,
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
    list: vi.fn(async () => ({ handoffs: links ? [savedReceipts].flat() : [] })),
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
  const session = { sessionId: 'meeting', projectId: 'project' } as WorkSession;
  await act(async () =>
    root.render(
      <IntlProvider locale="en">
        {links ? (
          <MeetingHandoffLinks
            sessionId={source ? 'meeting' : 'work'}
            {...(meeting ? { meeting } : {})}
          />
        ) : (
          <MeetingHandoff
            session={session}
            decision={
              {
                versionId: 'v1',
                content: { goal: 'Do work', acceptanceCriteria: [] as string[] },
              } as NonNullable<MeetingView['decisions']>[number]
            }
            onChange={async () => {}}
            startOpen={Boolean(onClose)}
            onClose={onClose}
          />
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
  const select = async (label: string, value: string) =>
    act(async () => {
      const el = container.querySelector(`select[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
  return { api, container, button, named, select };
}
it('handoff excludes meetings, other projects and archived targets and preserves unsent input', async () => {
  writeDraft('work', 'Keep this request');
  const f = await mount();
  await act(async () => f.button('open').click());
  expect(f.container.textContent).not.toContain('Other meeting');
  expect(f.container.textContent).not.toContain('Archived');
  expect(f.container.textContent).not.toContain('Other project');
  await f.select('target', 'work');
  await act(async () => f.button('start').click());
  expect(MeetingHandoffRequest.safeParse(f.api.send.mock.calls[0]?.[1]).success).toBe(true);
  expect(f.api.send).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({
      action: 'start',
      target: { kind: 'existing', sessionId: 'work' },
      targetHasDraft: true,
    }),
  );
  expect(readDraft('work')).toBe('Keep this request');
});
it('opening the handoff brings its form into view and puts focus on the target session', async () => {
  const reveal = vi.spyOn(Element.prototype, 'scrollIntoView');
  const f = await mount();
  const open = f.button('open');
  open.focus();
  await act(async () => open.click());
  const target = f.container.querySelector('select[aria-label="target"]');
  expect(document.activeElement).toBe(target);
  expect(reveal).toHaveBeenCalled();
  // Closing it leaves focus on the button that opened it.
  await act(async () => open.click());
  expect(f.container.querySelector('select[aria-label="target"]')).toBeNull();
  expect(document.activeElement).toBe(open);
});

it('asked for from the decision’s menu, the handoff starts on its form and says when it is closed', async () => {
  const onClose = vi.fn();
  const f = await mount(false, receipt, false, onClose);
  const target = f.container.querySelector('select[aria-label="target"]');
  expect(target).not.toBeNull();
  expect(document.activeElement).toBe(target);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => f.button('open').click());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('lost response reads its receipt first and retries only the original command', async () => {
  const f = await mount();
  f.api.send.mockRejectedValueOnce(new Error('connection lost'));
  f.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await act(async () => f.button('open').click());
  await f.select('fieldLabel', 'accept_checks');
  await act(async () => f.button('draft').click());
  expect(f.api.send.mock.calls[0]?.[1].permissionMode).toBe('accept_checks');
  expect(
    f.container.querySelector<HTMLSelectElement>('select[aria-label="fieldLabel"]')?.disabled,
  ).toBe(true);
  const first = f.api.send.mock.calls[0]![1];
  expect(f.api.receipt).toHaveBeenCalledWith('meeting', first.commandId);
  await act(async () => f.button('retry').click());
  expect(f.api.receipt).toHaveBeenCalledTimes(2);
  expect(f.api.send.mock.calls[1]![1]).toEqual(first);
});
it('a work session links back to its source meeting and decision', async () => {
  const f = await mount(true);
  expect(f.container.querySelector('a')?.getAttribute('href')).toContain('meeting');
  await act(async () => f.named('details').click());
  expect(f.container.textContent).toContain('v1');
});

it('starting a saved handoff checks its receipt and keeps the target draft', async () => {
  writeDraft('work', 'Still editing');
  const f = await mount(true);
  f.api.receipt.mockResolvedValue({ handoff: receipt });
  await act(async () => f.button('startDraft').click());
  expect(f.api.receipt).toHaveBeenCalledWith('meeting', 'h');
  expect(f.api.start).toHaveBeenCalledWith(
    'meeting',
    'h',
    expect.objectContaining({ targetHasDraft: true }),
  );
  expect(readDraft('work')).toBe('Still editing');
});
it('a pending start cannot overtake input added to the target after the first attempt', async () => {
  const f = await mount();
  f.api.send.mockRejectedValueOnce(new Error('connection lost'));
  f.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await act(async () => f.button('open').click());
  await f.select('target', 'work');
  await act(async () => f.button('start').click());
  writeDraft('work', 'New input since the uncertain start');
  await act(async () => f.button('retry').click());
  expect(f.api.send).toHaveBeenCalledTimes(1);
  expect(f.container.querySelector('[role="alert"]')?.textContent).toContain('draftChanged');
  expect(readDraft('work')).toBe('New input since the uncertain start');
});

it('a definite rejection with no receipt unlocks the handoff settings', async () => {
  const f = await mount();
  f.api.send.mockRejectedValueOnce(new ApiError(400, 'SCHEMA_INVALID', 'Invalid handoff fields'));
  await act(async () => f.button('open').click());
  await act(async () => f.button('draft').click());
  expect(f.api.receipt).toHaveBeenCalledOnce();
  expect(f.button('draft')?.disabled).toBe(false);
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('invalid');
});

it.each(['paused', 'awaiting_user'] as const)(
  '%s handoff runs still expose cancellation',
  async (status) => {
    const f = await mount(true, {
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: { runId: 'run1', phase: 'working', status, artifactVersionId: null },
    });
    await act(async () => f.button('cancel').click());
    expect(f.api.cancel).toHaveBeenCalledWith('meeting', 'h');
  },
);

it('a handoff sends only the chosen model', async () => {
  const f = await mount();
  await act(async () => f.button('open').click());
  expect(f.container.querySelector('select[aria-label="qualityPreset"]')).toBeNull();
  await act(async () => f.button('switchPrimary').click());
  await act(async () => f.button('start').click());
  expect(f.api.send).toHaveBeenCalledWith(
    'meeting',
    expect.objectContaining({
      execution: { choice: { modelProfile: 'model-b' } },
    }),
  );
});

it('a handoff carries the Advisor only when it was turned on, with the model chosen for it', async () => {
  const f = await mount();
  await act(async () => f.button('open').click());
  const outrider = () => f.container.querySelector<HTMLButtonElement>('[role="switch"]');
  expect(outrider()?.getAttribute('aria-checked')).toBe('false');
  expect(f.button('switchOutrider')).toBeUndefined();
  await act(async () => outrider()?.click());
  expect(outrider()?.getAttribute('aria-checked')).toBe('true');
  await act(async () => f.button('switchOutrider').click());
  await act(async () => f.button('start').click());
  const sent = f.api.send.mock.calls[0]?.[1] as MeetingHandoffRequest;
  expect(sent.execution).toMatchObject({ advisor: { modelProfile: 'model-b' } });
  expect(MeetingHandoffRequest.safeParse(sent).success).toBe(true);
});

it('links to the correction and offers cancellation while the result is awaiting adoption', async () => {
  const f = await mount(
    true,
    {
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: {
        runId: 'run2',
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
    true,
    {
      ...receipt,
      state: 'started',
      runId: 'run1',
      result: { runId: 'run1', phase: 'failed', status: 'failed', artifactVersionId: null },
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
    true,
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
      result: { runId: 'run1', phase: 'completed', status: 'succeeded', artifactVersionId: null },
    },
    true,
    undefined,
    {
      config: { participants: [person('p1', 'Moa'), person('p2', 'Loop')] },
      decisions: [],
    } as unknown as MeetingView,
  );
  const asks = () =>
    [...f.container.querySelectorAll('button')].filter((b) => b.textContent?.includes('askAgain'));
  expect(asks()).toHaveLength(1);
  f.api.rediscuss.mockRejectedValueOnce(new Error('connection lost'));
  await act(async () => asks()[0]?.click());
  await act(async () => asks()[0]?.click());
  const calls = f.api.rediscuss.mock.calls as unknown as [string, string, object][];
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[2]).toMatchObject({ ask: { participantId: 'p2', question: 'askQuestion' } });
  expect(calls[1]).toEqual(calls[0]);
});
it('reopening an uncertain handoff shows its frozen target instead of new-request defaults', async () => {
  const first = await mount();
  first.api.send.mockRejectedValueOnce(new Error('connection lost'));
  first.api.receipt.mockRejectedValueOnce(new Error('offline'));
  await act(async () => first.button('open').click());
  await first.select('target', 'work');
  await act(async () => first.button('start').click());
  const second = await mount();
  const target = second.container.querySelector('select[aria-label="target"]') as HTMLSelectElement;
  expect(target.value).toBe('work');
  expect(target.disabled).toBe(true);
});

describe('what became of a handoff', () => {
  const ended = (change: Partial<MeetingHandoffReceipt> = {}) =>
    ({
      ...receipt,
      state: 'started',
      runId: 'run1',
      targetTitle: 'Payment fixes',
      result: { runId: 'run1', phase: 'completed', status: 'succeeded', artifactVersionId: null },
      ...change,
    }) as MeetingHandoffReceipt;
  const meeting = {
    config: { participants: [] },
    decisions: [{ versionId: 'v1', content: { goal: 'No double orders', scope: [] } }],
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
    stale = false,
    worktree = { missing: false, removedAt: null } as object | null,
  } = {}) => {
    const passed = checks.filter((item) => item.verdict === 'pass').length;
    return {
      runResultBundle: vi.fn(async () => ({
        verdict: {
          checks: checks.length
            ? { kind: 'evaluated', passed, evaluatedTotal: checks.length, unconfiguredSiblings: 0 }
            : { kind: 'unconfigured' },
        },
        checks,
        checkQueue: [],
      })),
      verifications: vi.fn(async () => checks.map((item) => ({ ...item, stale }))),
      worktree: vi.fn(async () => worktree),
    };
  };
  const show = async (receipts: MeetingHandoffReceipt[], workspaces = evidence()) => {
    const f = await mount(true, receipts, true, undefined, meeting, workspaces);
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

  it('does not call the files changed when there is no working copy to compare', async () => {
    for (const worktree of [null, { missing: true, removedAt: null }]) {
      const f = await show([ended()], evidence({ stale: true, worktree }));
      expect(f.said[0]).toEqual(['completed', 'checksPassed', 'filesUnknown']);
    }
  });

  it('counts a failing check and says when nothing was checked', async () => {
    const failing = [check(), check({ commandId: 'e2e', name: 'e2e', verdict: 'fail' })];
    expect((await show([ended()], evidence({ checks: failing }))).said[0]).toContain(
      'checksFailed',
    );
    expect((await show([ended()], evidence({ checks: [] }))).said[0]).toContain('checksNone');
  });

  it('reads no checks for unfinished work or a deleted conversation', async () => {
    const working = ended({
      result: { runId: 'run1', phase: 'checking', status: 'running', artifactVersionId: null },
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
