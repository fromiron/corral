import type { RunEvidence, RunObservationLevels } from '@corral/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  ObservationCounts,
  ObservedCommands,
  ObservedReads,
} from '../src/components/RunObservation.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };

// docs/specs/features/execution-monitor.md: the run's counts on the view row, and Run info's
// files read and commands.

const observed = { level: 'observed' } as const;
const levels = (over: Partial<RunObservationLevels> = {}): RunObservationLevels => ({
  modelRequests: observed,
  context: observed,
  reasoning: observed,
  tools: observed,
  toolArgs: observed,
  commands: observed,
  fileWrites: observed,
  fileReads: observed,
  ...over,
});
const evidence = (over: Partial<RunEvidence> = {}): RunEvidence => ({
  runId: 'run_1',
  levels: levels(),
  counts: { readsAtLeast: 0, commands: 0, failed: 0 },
  reads: [],
  commands: [],
  retention: { tierB: 'kept', releasedAt: null },
  ...over,
});

function counts(value: RunEvidence | null, modelRequests = 2) {
  const onOpen = vi.fn();
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ObservationCounts evidence={value} modelRequests={modelRequests} onOpen={onOpen} />
    </IntlProvider>,
  );
  return { group: screen.getByRole('group', { name: 'What this run did' }), onOpen };
}

function sections(value: RunEvidence) {
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <section aria-label="reads">
        <ObservedReads evidence={value} />
      </section>
      <section aria-label="commands">
        <ObservedCommands evidence={value} />
      </section>
    </IntlProvider>,
  );
  return {
    reads: screen.getByRole('region', { name: 'reads' }),
    commands: screen.getByRole('region', { name: 'commands' }),
  };
}

describe('ObservationCounts', () => {
  it('labels agent reports without claiming that Corral saw no reads or commands', () => {
    const driver = { level: 'driver_reported' } as const;
    const value = evidence({
      levels: levels({
        fileReads: driver,
        commands: driver,
        modelRequests: { level: 'unobserved' },
      }),
      counts: { readsAtLeast: null, commands: null, failed: null },
      reported: { authority: 'driver_reported', reads: 2, writes: 1, commands: 1 },
    });
    const { group } = counts(value);
    expect(group).toHaveTextContent('Agent reported 2 reads');
    expect(group).toHaveTextContent('Agent reported 1 command');
    const { reads, commands } = sections(value);
    expect(reads).toHaveTextContent('Agent reported 2 reads');
    expect(reads).toHaveTextContent('Agent reported 2 reads · 1 write');
    expect(commands).toHaveTextContent('Agent reported 1 command');
    cleanup();
    const legacy = evidence({ levels: value.levels });
    expect(counts(legacy).group).not.toHaveTextContent(/none/i);
    expect(sections(legacy).commands).toHaveTextContent('Not observed');
  });

  it('keeps the host command ledger distinct from driver reports', () => {
    const driver = { level: 'driver_reported' } as const;
    const value = evidence({
      levels: levels({ fileReads: driver, commands: driver }),
      counts: { authority: 'host_verified', readsAtLeast: null, commands: 1, failed: 0 },
      reported: { authority: 'driver_reported', reads: null, writes: 1, commands: 2 },
      commands: [
        {
          operationId: 'cmd_1',
          program: 'check',
          exitCode: 0,
          durationMs: 1,
          changedFiles: 0,
          executionId: null,
          effectId: null,
        },
      ],
    });
    const { reads, commands } = sections(value);
    expect(reads).toHaveTextContent('Agent reported 1 write');
    expect(reads).not.toHaveTextContent('None');
    expect(commands).toHaveTextContent('Agent reported 2 commands');
    expect(commands).toHaveTextContent('Verified by Corral');
    expect(commands).toHaveTextContent('check');
    expect(commands).not.toHaveTextContent('3 commands');
  });

  it('tells a run that recorded nothing from one never observed and one whose record failed', () => {
    const empty = counts(evidence()).group;
    expect(empty).toHaveTextContent('Read none');
    expect(empty).toHaveTextContent('Commands none');
    expect(empty).toHaveTextContent('Model requests 2');
    expect(empty).not.toHaveTextContent('Failed');
    cleanup();
    const unobserved = counts(
      evidence({
        levels: levels({
          fileReads: { level: 'unobserved' },
          commands: { level: 'unobserved' },
          modelRequests: { level: 'unobserved' },
        }),
      }),
    ).group;
    expect(unobserved.textContent).toBe('Not observed');
    cleanup();
    const unobservedWork = counts(
      evidence({
        levels: levels({ fileReads: { level: 'unobserved' }, commands: { level: 'unobserved' } }),
      }),
    ).group;
    expect(unobservedWork.textContent).toBe('Not observed · Model requests 2');
    cleanup();
    const failed = counts(
      evidence({
        levels: levels({
          fileReads: { level: 'unavailable', reason: 'server_restart' },
          commands: { level: 'unavailable', reason: 'writer_failed' },
        }),
      }),
    ).group;
    expect(failed).toHaveTextContent('Read not recorded · server restarted');
    expect(failed).toHaveTextContent('Commands not recorded · writing failed');
    expect(failed).not.toHaveTextContent('none');
    expect(failed).not.toHaveTextContent(/\b0\b/);
    cleanup();
    const unrecorded = counts(
      evidence({
        levels: levels({
          fileReads: { level: 'unavailable', reason: 'server_restart' },
          commands: { level: 'unavailable', reason: 'server_restart' },
          modelRequests: { level: 'unavailable', reason: 'server_restart' },
        }),
      }),
    ).group;
    expect(unrecorded.textContent).toBe('Not recorded · server restarted · Model requests 2');
    cleanup();
    expect(counts(null, 3).group.textContent).toBe('Model requests 3');
  });

  it('counts reads at least when shell commands ran, names failures only when some failed, and opens Run info at the section', async () => {
    const user = userEvent.setup();
    const { group, onOpen } = counts(
      evidence({
        levels: levels({ fileReads: { level: 'partial', reason: 'shell_commands' } }),
        counts: { readsAtLeast: 3, commands: 2, failed: 1 },
      }),
      5,
    );
    const read = within(group).getByRole('button', { name: 'Read ≥3, at least 3 files read' });
    expect(read).toHaveTextContent('Read ≥3');
    await user.click(read);
    await user.click(within(group).getByRole('button', { name: 'Failed 1' }));
    await user.click(within(group).getByRole('button', { name: 'Commands 2' }));
    await user.click(within(group).getByRole('button', { name: 'Model requests 5' }));
    expect(onOpen.mock.calls.map(([section]) => section)).toEqual([
      'reads',
      'commands',
      'commands',
      'usage',
    ]);
    cleanup();
    expect(
      counts(evidence({ counts: { readsAtLeast: 1, commands: 1, failed: 0 } })).group,
    ).not.toHaveTextContent('Failed');
  });

  it('keeps only the failure count where Run info says the rest, and no group when none failed', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const failedOnly = (value: RunEvidence | null) =>
      render(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <ObservationCounts evidence={value} modelRequests={5} onOpen={onOpen} failedOnly />
        </IntlProvider>,
      );
    failedOnly(
      evidence({
        levels: levels({ fileReads: { level: 'partial', reason: 'shell_commands' } }),
        counts: { readsAtLeast: 3, commands: 2, failed: 1 },
      }),
    );
    const group = screen.getByRole('group', { name: 'What this run did' });
    expect(group.textContent).toBe('Failed 1');
    await user.click(within(group).getByRole('button', { name: 'Failed 1' }));
    expect(onOpen.mock.calls).toEqual([['commands']]);
    cleanup();
    failedOnly(evidence({ counts: { readsAtLeast: 3, commands: 2, failed: 0 } }));
    expect(screen.queryByRole('group')).toBeNull();
    cleanup();
    failedOnly(
      evidence({
        levels: levels({
          fileReads: { level: 'unobserved' },
          commands: { level: 'unobserved' },
          modelRequests: { level: 'unobserved' },
        }),
      }),
    );
    expect(screen.queryByRole('group')).toBeNull();
    cleanup();
    failedOnly(null);
    expect(screen.queryByRole('group')).toBeNull();
  });
});

describe('Run info: files read and commands', () => {
  it('lists what was recorded, and says so in words when nothing was, or it was not observed or not recorded', () => {
    const listed = sections(
      evidence({
        levels: levels({ fileReads: { level: 'partial', reason: 'shell_commands' } }),
        counts: { readsAtLeast: 2, commands: 2, failed: 1 },
        reads: [
          {
            path: 'src/pay/round.ts',
            contentHash: 'a'.repeat(64),
            toolCallId: 'call_1',
            level: 'observed',
          },
          {
            path: 'docs/notes.md',
            contentHash: 'b'.repeat(64),
            toolCallId: null,
            level: 'partial',
          },
        ],
        commands: [
          {
            operationId: 'op_1',
            program: 'pnpm',
            exitCode: 1,
            durationMs: 1200,
            changedFiles: 2,
            executionId: 'exec_1',
            effectId: 'effect_1',
          },
          {
            operationId: 'op_2',
            program: 'git',
            exitCode: null,
            durationMs: null,
            changedFiles: 0,
            executionId: 'exec_1',
            effectId: null,
          },
          {
            operationId: 'op_short',
            program: 'node',
            exitCode: 0,
            durationMs: 38,
            changedFiles: 0,
            executionId: 'exec_1',
            effectId: null,
          },
        ],
      }),
    );
    expect(within(listed.reads).getByText('src/pay/round.ts')).toBeVisible();
    expect(within(listed.reads).getByText('docs/notes.md')).toBeVisible();
    expect(within(listed.reads).getByText('partly observed')).toBeVisible();
    expect(within(listed.reads).getByText('Unrecorded reads: shell commands 2')).toBeVisible();
    const [failing, unknown, short] = within(listed.commands).getAllByRole('listitem');
    expect(failing).toHaveTextContent('pnpm · exit 1 · 1.2 s · 2 files changed');
    expect(unknown).toHaveTextContent('git · no exit code');
    expect(short).toHaveTextContent('node · exit 0 · 0.038 s');
    cleanup();
    const empty = sections(evidence());
    expect(within(empty.reads).getByText('None')).toBeVisible();
    expect(within(empty.commands).getByText('None')).toBeVisible();
    cleanup();
    const unobserved = sections(
      evidence({
        levels: levels({ fileReads: { level: 'unobserved' }, commands: { level: 'unobserved' } }),
      }),
    );
    expect(within(unobserved.reads).getByText('Not observed')).toBeVisible();
    expect(within(unobserved.commands).getByText('Not observed')).toBeVisible();
    expect(unobserved.reads).not.toHaveTextContent('None');
    cleanup();
    const failed = sections(
      evidence({
        levels: levels({
          fileReads: { level: 'unavailable', reason: 'queue_full' },
          commands: { level: 'unavailable', reason: 'not_recorded' },
        }),
      }),
    );
    expect(within(failed.reads).getByText('Not recorded · queue full')).toBeVisible();
    expect(within(failed.commands).getByText('Not recorded · nothing was written')).toBeVisible();
    expect(failed.reads).not.toHaveTextContent('None');
  });

  it('a command that changed files opens its call’s changes from its row, when its call is known', async () => {
    const user = userEvent.setup();
    const onOpenCall = vi.fn();
    const command = (operationId: string, program: string, changedFiles: number) => ({
      operationId,
      program,
      exitCode: 0,
      durationMs: null,
      changedFiles,
      executionId: 'exec_1',
      effectId: `effect_${operationId}`,
    });
    const calls: Record<string, string> = { effect_op_1: 'call_1', effect_op_3: 'call_3' };
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ObservedCommands
          evidence={evidence({
            commands: [
              command('op_1', 'pnpm', 2),
              command('op_2', 'git', 1),
              command('op_3', 'ls', 0),
            ],
          })}
          callOf={(row) => calls[row.effectId ?? '']}
          onOpenCall={onOpenCall}
        />
      </IntlProvider>,
    );
    const [known, unknown, unchanged] = screen.getAllByRole('listitem') as HTMLElement[];
    if (!known || !unknown || !unchanged) throw new Error('rows missing');
    expect(known).toHaveTextContent('pnpm · exit 0 · 2 files changed');
    await user.click(within(known).getByRole('button', { name: 'pnpm · 2 files changed' }));
    expect(onOpenCall.mock.calls).toEqual([['call_1']]);
    expect(unknown).toHaveTextContent('git · exit 0 · 1 file changed');
    expect(within(unknown).queryByRole('button')).toBeNull();
    expect(within(unchanged).queryByRole('button')).toBeNull();
  });
});
