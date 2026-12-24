import { describe, expect, it } from 'vitest';
import { refusalKind } from './refusal.ts';

// UX-04: a refused start says what to do next, in the person's language.

describe('refused start (UX-04)', () => {
  it('tells a missing sign-in from a missing model and a busy runtime', () => {
    expect(
      refusalKind({
        code: 'CAPABILITY_DENIED',
        message: 'model-a: sign in to OpenAI under Settings → Models',
      }),
    ).toBe('signin');
    expect(refusalKind({ code: 'SCHEMA_INVALID', message: 'model-x: no such model profile' })).toBe(
      'profile',
    );
    expect(refusalKind({ code: 'SCHEMA_INVALID', message: 'openai has no model gpt-x' })).toBe(
      'profile',
    );
    expect(refusalKind({ code: 'RUN_ALREADY_ACTIVE', message: 'a run is active' })).toBe('busy');
    expect(refusalKind({ code: 'RESOURCE_CAPACITY', message: 'busy' })).toBe('busy');
    expect(refusalKind({ code: 'LIMIT_REACHED', message: 'too large' })).toBe('limit');
    expect(refusalKind({ code: 'TARGET_NOT_FOUND', message: 'run x has no version y' })).toBe(
      'reference',
    );
  });

  it('reads a recorded refusal without its code from the message', () => {
    expect(refusalKind({ message: 'model-a: sign in to OpenAI under Settings → Models' })).toBe(
      'signin',
    );
    expect(refusalKind({ message: 'Choose an item before continuing.' })).toBe('other');
  });

  it('says that required checks need a working copy, in place of the server’s words', () => {
    expect(
      refusalKind({ code: 'POLICY_DENIED', message: 'Required checks need a working copy' }),
    ).toBe('checksNeedCopy');
  });

  it('calls a lost answer a network failure, not a refusal', () => {
    expect(refusalKind({ network: true, message: 'Failed to fetch' })).toBe('network');
  });
});

it('distinguishes terminal ownership from another Run, including recorded legacy refusals', () => {
  expect(
    refusalKind({
      code: 'RUN_ALREADY_ACTIVE',
      message: 'working copy terminal writer custom_id has not released ownership',
    }),
  ).toBe('terminal');
  expect(
    refusalKind({ message: 'working copy writer terminal_123 has not released ownership' }),
  ).toBe('terminal');
  expect(
    refusalKind({
      code: 'RUN_ALREADY_ACTIVE',
      message: 'working copy writer run_123 has not released ownership',
    }),
  ).toBe('busy');
});

it('classifies current terminal ownership from structured fields independently of wording', () => {
  const owner = {
    kind: 'terminal' as const,
    id: 'custom_owner',
    sessionId: 'session',
    state: 'active' as const,
  };
  expect(refusalKind({ code: 'RUN_ALREADY_ACTIVE', message: 'localized new wording', owner })).toBe(
    'terminal',
  );
  expect(
    refusalKind({
      code: 'RUN_ALREADY_ACTIVE',
      message: 'localized new wording',
      owner: { ...owner, state: 'uncertain' },
    }),
  ).toBe('terminalUncertain');
  expect(
    refusalKind({
      code: 'RESOURCE_CAPACITY',
      message: 'localized new wording',
      owner: { ...owner, state: 'uncertain' },
    }),
  ).toBe('terminalUncertain');
});

it('distinguishes unsupported image input from missing credentials', () => {
  expect(
    refusalKind({
      code: 'CAPABILITY_DENIED',
      message: 'this model has no confirmed image input support',
    }),
  ).toBe('image');
  const agent = { code: 'CAPABILITY_DENIED', reason: 'images_not_supported' } as const;
  expect(
    refusalKind({ ...agent, message: 'The selected external agent does not support images.' }),
  ).toBe('image');
  expect(
    refusalKind({
      ...agent,
      message:
        'Check the external agent in Settings to confirm image support before sending images.',
    }),
  ).toBe('agentImage');
  expect(
    refusalKind({
      code: 'CAPABILITY_DENIED',
      message: 'Linux worker isolation is unavailable on this OS',
    }),
  ).toBe('capability');
});

// features/advisor.md "두는 곳" (대화): a request whose advisor's model could not be prepared does
// not start, and the refusal says it is the advisor's model, whatever the model's own trouble was.
it("tells the advisor's model apart from the conversation's", () => {
  for (const message of [
    'model-x: no such model profile',
    'model-a: sign in to OpenAI under Settings → Models',
    'openai: has no model gpt-x',
  ])
    for (const code of ['SCHEMA_INVALID', 'CAPABILITY_DENIED', undefined])
      expect(refusalKind({ code, message, reason: 'advisor_model' })).toBe('advisor');
  // A lost answer stays a lost answer.
  expect(
    refusalKind({
      network: true,
      reason: 'advisor_model',
      message: 'model-x: no such model profile',
    }),
  ).toBe('network');
  // The conversation's own model is not the advisor's.
  expect(refusalKind({ message: 'model-x: no such model profile' })).toBe('profile');
});

// A refusal over a holder names it (workbench.md 공유 개발 모드, api-contract.md 오류): only
// another run gets the queue, and an unconfirmed holder is told apart from one at work.
it('names the holder of the copy, and only another run is busy', () => {
  const holder = (
    kind: 'run' | 'task' | 'operation',
    state: 'active' | 'uncertain' = 'active',
    operationKind?: string,
  ) => ({
    code: 'RUN_ALREADY_ACTIVE',
    message: 'working copy writer holder has not released ownership',
    owner: {
      kind,
      id: 'holder',
      sessionId: 'session',
      state,
      ...(operationKind ? { operationKind } : {}),
    },
  });
  expect(refusalKind(holder('run'))).toBe('busy');
  expect(refusalKind(holder('task'))).toBe('heldTask');
  expect(refusalKind(holder('operation', 'active', 'document.save'))).toBe('heldDocument');
  expect(refusalKind(holder('operation', 'active', 'git.commit'))).toBe('heldGit');
  expect(refusalKind(holder('operation', 'active', 'deployment'))).toBe('heldDeployment');
  expect(refusalKind(holder('operation', 'active', 'setup'))).toBe('heldSetup');
  expect(refusalKind(holder('operation', 'active', 'something.new'))).toBe('heldOperation');
  expect(refusalKind(holder('run', 'uncertain'))).toBe('runUncertain');
  expect(refusalKind(holder('task', 'uncertain'))).toBe('taskUncertain');
  expect(refusalKind(holder('operation', 'uncertain', 'git.pull'))).toBe('operationUncertain');
  expect(refusalKind({ ...holder('task'), code: 'RESOURCE_CAPACITY' })).toBe('heldTask');
});
