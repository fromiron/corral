import type { StartRunRequest } from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import { mainAgent } from '../src/execution.ts';
import { createWorkStarter } from '../src/work-start.ts';
import { request } from './request-fixtures.ts';

const base = request({ mode: 'live' });

describe('direct folder for the conversation lead', () => {
  it('gives list, read and commands, and says the project source folder', () => {
    const main = mainAgent(base, {
      workspace: { mode: 'direct' },
    });
    expect(main.allowedWorkTools).toEqual(
      expect.arrayContaining(['list_files', 'read_file', 'run_command']),
    );
    for (const tool of ['write_file', 'delete_file', 'move_file', 'preview_file'] as const)
      expect(main.allowedWorkTools).not.toContain(tool);
    expect(main.prompt).toContain('work directly in the project source folder');
    expect(main.prompt).not.toContain('The session has a working copy');
    expect(main.prompt).not.toMatch(/\/(?:home|tmp|Users)\//);
  });

  it('a working copy still writes in the copy, not the project source folder', () => {
    const main = mainAgent(base, {
      workspace: { mode: 'copy' },
    });
    expect(main.allowedWorkTools).toEqual(
      expect.arrayContaining(['list_files', 'read_file', 'write_file', 'run_command']),
    );
    expect(main.prompt).toContain("this session's working copy");
    expect(main.prompt).not.toContain('work directly in the project source folder');
  });

  it('offers a change diagram in the existing implementation reply only for editable copies', () => {
    const copy = { workspace: { mode: 'copy' } } as const;
    for (const choice of [
      base.choice,
      { modelProfile: 'external', externalAgent: { agentId: 'agent_external' } },
    ]) {
      const task = { ...base, choice };
      const writer = mainAgent(task, copy);
      expect(writer.prompt).toContain('corral-visual');
      expect(writer.prompt).toContain('what changed');
      expect(writer.prompt).toContain('visible effect');
      expect(writer.prompt).toContain('diagram_diff');
      if (!choice.externalAgent) {
        expect(writer.prompt).toMatch(/corral-visual-blocks.*prose/i);
        expect(writer.prompt).not.toContain('```corral-visual');
      }
      expect(mainAgent({ ...task, taskScope: 'review_only' }, copy).prompt).not.toContain(
        'diagram_diff',
      );
      expect(mainAgent({ ...task, brief: '/plan change the router' }, copy).prompt).not.toContain(
        'diagram_diff',
      );
      expect(mainAgent(task, { workspace: { mode: 'direct' } }).prompt).not.toContain(
        'diagram_diff',
      );
      expect(mainAgent(task).prompt).not.toContain('diagram_diff');
      expect(mainAgent(task, { ...copy, aside: true }).prompt).not.toContain('diagram_diff');
      expect(mainAgent(task, { ...copy, evaluation: true }).prompt).not.toContain('diagram_diff');
    }
  });

  it('does not grant file tools when no workspace is supplied', () => {
    const main = mainAgent(base);
    expect(main.allowedWorkTools).toEqual([]);
    expect(main.prompt).toContain('no linked folder');
  });

  it('an unlinked folder gives no file tools and tells the person to link one', () => {
    const main = mainAgent(base, {
      workspace: { mode: 'none', reason: 'unlinked' },
    });
    for (const tool of ['list_files', 'read_file', 'write_file', 'run_command'] as const)
      expect(main.allowedWorkTools).not.toContain(tool);
    expect(main.prompt).toContain('no linked folder');
    expect(main.prompt).toContain('link a folder');
    expect(main.prompt).not.toMatch(/\/(?:home|tmp|Users)\//);
  });

  it('a missing linked folder gives no file tools and tells the person to check the link', () => {
    const main = mainAgent(base, {
      workspace: { mode: 'none', reason: 'missing' },
    });
    expect(main.allowedWorkTools).not.toContain('read_file');
    expect(main.prompt).toContain('unavailable');
    expect(main.prompt).toContain('folder link');
  });

  it('review-only direct work does not gain a command', () => {
    const main = mainAgent(
      { ...base, taskScope: 'review_only' },
      {
        workspace: { mode: 'direct' },
      },
    );
    expect(main.allowedWorkTools).toContain('read_file');
    expect(main.allowedWorkTools).not.toContain('run_command');
    expect(main.allowedWorkTools).not.toContain('write_file');
  });

  it('the next run start reads the folder mode and does not keep tools the folder lost', async () => {
    const captured: StartRunRequest[] = [];
    let available = true;
    const starter = createWorkStarter({
      startRun: (request) => {
        captured.push(request);
        return {
          runId: 'run_1',
          receipt: {
            commandId: request.commandId,
            runId: 'run_1',
            status: 'applied',
            acceptedSeq: 1,
            target: 'run:run_1',
            requestedBoundary: 'immediate',
            relatedEventIds: [],
          },
        };
      },
      fileTools: () => (available ? { mode: 'direct' } : { mode: 'none', reason: 'missing' }),
      sessionHarness: () => ({ profileId: 'session-default', revision: 1 }),
    });
    await starter.start({ ...base, sessionId: 'session_1' });
    expect(captured[0]!.main.allowedWorkTools).toEqual(
      expect.arrayContaining(['read_file', 'run_command']),
    );
    available = false;
    await starter.start({ ...base, sessionId: 'session_1', commandId: 'cmd_next' });
    const main = captured[1]!.main;
    expect(main.allowedWorkTools).not.toContain('read_file');
    expect(main.allowedWorkTools).not.toContain('run_command');
    expect(main.prompt).toContain('unavailable');
  });
});
