import { describe, expect, it } from 'vitest';
import { toolPermission } from '../src/tool-policy.ts';

const actionOf = (...args: Parameters<typeof toolPermission>) => toolPermission(...args).action;

it.each(['legacy', 'ask', 'accept_edits', 'accept_checks', 'auto'] as const)(
  'requires one explicit decision for every credential mutation in %s mode',
  (mode) => {
    for (const proposal of [
      { name: 'write_file', args: { path: 'nested/.env.example' } },
      { name: 'write', args: { path: '.environment-local' } },
      { name: 'edit', args: { path: 'test-data/identity.pem' } },
      { name: 'delete_file', args: { path: 'test-data/fixture.key' } },
      { name: 'move_file', args: { from: 'test.key', to: 'notes.txt' } },
      { name: 'move_file', args: { from: 'notes.txt', to: 'test.key' } },
      {
        name: 'edit_hashline',
        args: { version: 1, path: 'notes', tag: 'ABCD', ops: 'MV test.key' },
      },
    ]) {
      expect(toolPermission(undefined, proposal, undefined, mode)).toMatchObject({
        action: 'ask',
        namedAsk: true,
      });
      expect(actionOf([{ default: 'deny', rules: [] }], proposal, undefined, mode)).toBe('deny');
    }
  },
);

describe('permission presets (ABS-02)', () => {
  it('Ask does not interrupt Corral result bookkeeping but preserves explicit asks', () => {
    for (const name of ['write_artifact', 'submit_result']) {
      const descriptor = {
        name,
        source: 'corral' as const,
        exposure: 'direct' as const,
        schemaHash: 'a'.repeat(64),
        sideEffect: 'workspace' as const,
      };
      expect(actionOf(undefined, { name, args: {} }, undefined, 'ask', descriptor)).toBe('allow');
      expect(
        actionOf([{ default: 'ask', rules: [] }], { name, args: {} }, undefined, 'ask', descriptor),
      ).toBe('ask');
    }
  });
  it('a scoped Hashline move grant covers both source and destination', () => {
    const allow = {
      default: 'deny' as const,
      rules: [
        {
          tool: 'edit_hashline',
          action: 'allow' as const,
          descriptorHash: 'a'.repeat(64),
          path: { argument: 'path', prefix: 'src' },
        },
      ],
    };
    const proposal = (ops: string) => ({
      name: 'edit_hashline',
      args: { version: 1, path: 'src/a', tag: 'ABCD', ops },
    });
    expect(actionOf([allow], proposal('MV src/b'), 'a'.repeat(64), 'auto')).toBe('allow');
    expect(actionOf([allow], proposal('MV protected/b'), 'a'.repeat(64), 'auto')).toBe('deny');
    expect(
      actionOf([allow], proposal('[src/a#ABCD]\nMV "protected/b"'), 'a'.repeat(64), 'auto'),
    ).toBe('deny');
    const deny = {
      default: 'ask' as const,
      rules: [
        {
          tool: 'edit_hashline',
          action: 'deny' as const,
          path: { argument: 'path', prefix: 'protected' },
        },
      ],
    };
    expect(actionOf([deny], proposal('MV protected/b'), undefined, 'auto')).toBe('deny');
    expect(actionOf([allow], proposal('MV src/b\nCUT 1.=2'), 'a'.repeat(64), 'auto')).toBe('deny');
  });
  it('Ask asks for writes and commands while observation stays allowed', () => {
    expect(actionOf(undefined, { name: 'write_file', args: {} }, undefined, 'ask')).toBe('ask');
    expect(actionOf(undefined, { name: 'run_command', args: {} }, undefined, 'ask')).toBe('ask');
    expect(actionOf(undefined, { name: 'read_file', args: {} }, undefined, 'ask')).toBe('allow');
  });
  it('Accept edits admits managed file edits, but asks for processes', () => {
    expect(actionOf(undefined, { name: 'edit', args: {} }, undefined, 'accept_edits')).toBe(
      'allow',
    );
    expect(actionOf(undefined, { name: 'run_command', args: {} }, undefined, 'accept_edits')).toBe(
      'ask',
    );
  });
  it('Auto never defeats existing deny or ask policies; absent mode stays legacy', () => {
    expect(
      actionOf(
        [{ default: 'deny', rules: [] }],
        { name: 'read_file', args: {} },
        undefined,
        'auto',
      ),
    ).toBe('deny');
    expect(
      actionOf(
        [{ default: 'ask', rules: [] }],
        { name: 'write_file', args: {} },
        undefined,
        'auto',
      ),
    ).toBe('ask');
    expect(actionOf(undefined, { name: 'write_file', args: {} }, undefined)).toBe('allow');
  });
});

it('accept_checks only delegates registered checks and previews to their owned brokers', () => {
  expect(actionOf(undefined, { name: 'preview_file', args: {} }, undefined, 'accept_checks')).toBe(
    'ask',
  );
  expect(
    actionOf(
      undefined,
      { name: 'update_plan', args: {} },
      undefined,
      'accept_checks',
      {
        name: 'update_plan',
        schemaHash: 'a'.repeat(64),
        source: 'corral',
        exposure: 'direct',
        sideEffect: 'unknown',
      },
      'owned_worktree',
    ),
  ).toBe('ask');
  for (const name of ['write_file', 'run_check', 'preview_app', 'preview_action']) {
    const call = { name, args: {} };
    expect(actionOf(undefined, call, undefined, 'accept_checks', undefined, 'owned_worktree')).toBe(
      'allow',
    );
    expect(actionOf(undefined, call, undefined, 'accept_checks')).toBe('ask');
    for (const action of ['ask', 'deny'] as const)
      expect(
        actionOf(
          [{ default: action, rules: [] }],
          call,
          undefined,
          'accept_checks',
          undefined,
          'owned_worktree',
        ),
      ).toBe(action);
  }
  expect(
    actionOf(
      undefined,
      { name: 'run_command', args: { mode: 'service', command: 'node server.js' } },
      undefined,
      'accept_checks',
      undefined,
      'owned_worktree',
    ),
  ).toBe('ask');
});

it('keeps legacy preview and image prompts while every auto source respects policy asks and denials', () => {
  for (const name of ['generate_image', 'preview_app', 'preview_action']) {
    const proposal = { name, args: {} };
    expect(actionOf([], proposal, undefined, 'legacy')).toBe('ask');
    expect(actionOf([], proposal, undefined, 'auto')).toBe('allow');
    for (const action of ['ask', 'deny'] as const) {
      expect(
        actionOf(
          [{ default: 'ask', rules: [{ tool: name, action }] }],
          proposal,
          undefined,
          'auto',
        ),
      ).toBe(action);
    }
  }
});
