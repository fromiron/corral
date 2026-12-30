import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { RequestLine } from '../src/components/RequestInputs.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import type { RequestInputs } from '../src/run/request-inputs.ts';

// docs/specs/features/transparent-context.md: the request line and what it opens.

const BODY = '---\nname: skill-a\n---\nDo the thing.';
const BODY_HASH = 'f84f1cbea0f6a4d5b1c4ce3d2a1dd3b84d9b7d0b6ff0d21c07cf0e6c8a1e4f6d';

async function hashOf(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const inputs = (bodyHash: string): RequestInputs => ({
  modelCallId: 'call_2',
  no: 2,
  recorded: true,
  sent: true,
  purpose: 'turn',
  instructions: {
    request: { text: 'Summarize', bytes: 9 },
    role: { text: 'Write plainly.', bytes: 14 },
    criteria: { lines: ['Names its sources.'], changed: false },
    directives: [
      { directiveId: 'dir_1', text: 'Shorter.', origin: 'user', state: 'first', since: 2 },
    ],
  },
  skills: [
    {
      name: 'skill-a',
      resourceHash: 'a'.repeat(64),
      entry: 'skills/skill-a/SKILL.md',
      state: 'sent',
      bytes: 512,
      bodyHash,
    },
    {
      name: 'skill-b',
      resourceHash: 'b'.repeat(64),
      entry: 'skills/skill-b/SKILL.md',
      state: 'read_absent',
      bytes: null,
      bodyHash: 'c'.repeat(64),
    },
    {
      name: 'skill-c',
      resourceHash: 'c'.repeat(64),
      entry: 'skills/skill-c/SKILL.md',
      state: 'listed',
      bytes: null,
      bodyHash: null,
    },
  ],
  otherSkills: { count: 4, indexBytes: 2048 },
  material: { versions: [], toolResults: [], texts: 1, otherRefs: 0, conversationTurns: null },
  corral: [{ name: 'corral_state', bytes: 900 }],
  toolOutputs: [],
  size: {
    usage: {
      coverage: 'request',
      completeness: 'complete',
      usedTokens: 15800,
      parts: [
        { category: 'messages', tokens: 7400 },
        { category: 'system_prompt', tokens: 5200 },
        { category: 'system_tools', tokens: 3200 },
      ],
    },
    stage: 'payload',
    assembledBytes: 4000,
    sentBytes: 4100,
    provider: null,
  },
  fresh: { skillBodies: ['skill-a'], versions: [], toolResults: 0 },
  changed: { messagesDelta: 1200, sections: ['corral_state'] },
});

const entry = {
  kind: 'request' as const,
  seq: 9,
  modelCallId: 'call_2',
  no: 2,
  open: false,
  directives: [{ directiveId: 'dir_1', text: 'Shorter.', origin: 'user' as const }],
  checkpointId: null,
};

function show(value: RequestInputs | undefined, read = vi.fn(async () => BODY)) {
  render(
    <IntlProvider locale="en" messages={messages}>
      <RequestLine
        entry={{ ...entry, no: value?.no ?? entry.no }}
        inputs={value}
        projection={null}
        readSkillBody={read}
      />
    </IntlProvider>,
  );
  return read;
}

describe('RequestLine', () => {
  it('opens only the trusted version metadata and copies its full hash without reading a body', async () => {
    const user = userEvent.setup();
    const value = inputs(BODY_HASH);
    const hash = '0f'.repeat(32);
    value.instructions.project = {
      source: 'CLAUDE.md',
      imported: 'AGENTS.md',
      hash,
      bytes: 4211,
      estimatedTokens: 511,
    };
    value.size.provider = {
      inputTokens: 1034,
      outputTokens: 2,
      cachedInputTokens: null,
      reasoningTokens: null,
    };
    const read = show(value);
    await user.click(screen.getByRole('button', { name: /Request 2/ }));
    const instructions = screen.getByRole('region', { name: 'Instructions' });
    const file = within(instructions).getByRole('button', { name: /CLAUDE.md → AGENTS.md/ });
    expect(file).toHaveTextContent('Trusted project file');
    expect(file).toHaveTextContent('4,211 UTF-8 bytes');
    expect(file).toHaveTextContent('Estimated section size · 511 tokens');
    file.focus();
    await user.keyboard('{Enter}');
    expect(within(instructions).getByText(hash)).toBeVisible();
    await user.click(within(instructions).getByRole('button', { name: 'Copy file hash' }));
    expect(await navigator.clipboard.readText()).toBe(hash);
    expect(read).not.toHaveBeenCalled();
    const size = screen.getByRole('region', { name: 'Size' });
    expect(size).toHaveTextContent('Provider counted 1,034 input tokens');
    expect(size).not.toHaveTextContent('0 from cache');
  });

  it('shows separately signed estimate and reported changes with the original comparison number', async () => {
    const user = userEvent.setup();
    const value = inputs(BODY_HASH);
    value.no = 3;
    value.changed = { previousNo: 1, messagesDelta: -240, sections: [] };
    value.comparison = {
      previousNo: 1,
      compacted: true,
      estimated: {
        total: -125,
        addedMessages: 60,
        removedMessages: -300,
        tools: 55,
        skills: 50,
        unattributed: 10,
      },
      reported: { input: -70, cached: -800 },
    };
    show(value);
    await user.click(screen.getByRole('button', { name: /Request 3/ }));
    const comparison = screen.getByRole('region', { name: 'Token changes since request 1' });
    const estimated = within(comparison).getByRole('group', { name: 'Estimated input' });
    expect(estimated).toHaveTextContent('Message blocks added+60');
    expect(estimated).toHaveTextContent('Message blocks removed−300');
    expect(estimated).toHaveTextContent('Tool schemas+55');
    expect(estimated).toHaveTextContent('Unattributed+10');
    expect(estimated).toHaveTextContent('Total−125');
    expect(estimated).not.toHaveTextContent('−70');
    const reported = within(comparison).getByRole('group', { name: 'Reported by provider' });
    expect(reported).toHaveTextContent('Input−70');
    expect(reported).toHaveTextContent('Cached input−800');
    expect(reported).not.toHaveTextContent('Output');
    expect(comparison).toHaveTextContent('Corral compacted the context between these requests.');
    expect(screen.queryByText(/Since request 2/)).toBeNull();
  });

  it('says on the closed line only what this request carried first, and opens to instructions, skills and material', async () => {
    const user = userEvent.setup();
    const read = show(inputs(await hashOf(BODY)));
    const line = screen.getByRole('button', { name: /Request 2/ });
    expect(line).toHaveTextContent('with your instruction');
    expect(line).toHaveTextContent('1 skill body');
    expect(line).toHaveTextContent('~15.8k tokens');
    expect(read).not.toHaveBeenCalled();
    await user.click(line);
    await waitFor(() =>
      expect(
        screen.getByText(
          'Since request 1: 1 new instruction · 1 skill body · messages +1.2k tokens · Current state changed',
        ),
      ).toBeVisible(),
    );
    const instructions = screen.getByRole('region', { name: 'Instructions' });
    expect(within(instructions).getByText('Shorter.')).toBeVisible();
    expect(within(instructions).getByText('first carried in this request')).toBeVisible();
    const skills = screen.getByRole('region', { name: 'Skills' });
    expect(within(skills).getByText('body carried · 512 B')).toBeVisible();
    expect(within(skills).getByText('read, but its body is not in this request')).toBeVisible();
    expect(within(skills).getByText('listed only')).toBeVisible();
    expect(within(skills).queryByRole('button', { name: /skill-c/ })).toBeNull();
    expect(within(skills).getByText('4 other usable skills')).toBeVisible();
    await user.click(within(skills).getByRole('button', { name: /skill-a/ }));
    expect(read).toHaveBeenCalledWith({
      resourceHash: 'a'.repeat(64),
      entry: 'skills/skill-a/SKILL.md',
    });
    await waitFor(() => expect(within(skills).getByText(/Do the thing\./)).toBeVisible());
  });

  it('shows no skill text when the stored one is not the one the request carried', async () => {
    const user = userEvent.setup();
    show(inputs(BODY_HASH));
    await user.click(screen.getByRole('button', { name: /Request 2/ }));
    await user.click(screen.getByRole('button', { name: /skill-a/ }));
    await waitFor(() =>
      expect(screen.getByText(/The text from then cannot be opened/)).toBeVisible(),
    );
    expect(screen.queryByText(/Do the thing\./)).toBeNull();
  });

  it('says the text cannot be opened when the bundle is gone', async () => {
    const user = userEvent.setup();
    show(
      inputs(await hashOf(BODY)),
      vi.fn(async () => {
        throw new Error('missing');
      }),
    );
    await user.click(screen.getByRole('button', { name: /Request 2/ }));
    await user.click(screen.getByRole('button', { name: /skill-a/ }));
    await waitFor(() =>
      expect(screen.getByText(/The text from then cannot be opened/)).toBeVisible(),
    );
  });

  it('is not a control when the request has no record of what it carried', () => {
    show(undefined);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Request 2')).toBeVisible();
  });
});

const assembled = (messages: Record<string, unknown>[]) => messages;

function actions(
  props: Partial<Parameters<typeof RequestLine>[0]>,
  checkpointId: string | null,
  value: RequestInputs | undefined = undefined,
) {
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <RequestLine entry={{ ...entry, checkpointId }} inputs={value} projection={null} {...props} />
    </IntlProvider>,
  );
}

describe('RequestLine actions', () => {
  it('opens the context assembled for the request and its point in the run from beside the line', async () => {
    const user = userEvent.setup();
    const readContext = vi.fn(async () =>
      assembled([
        { role: 'user', content: 'Summarize the notes.' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'The notes come first.' },
            { type: 'text', text: 'Reading them.' },
            {
              type: 'toolCall',
              id: 'call_read',
              name: 'read_file',
              arguments: { path: 'notes.md' },
            },
          ],
        },
        {
          role: 'toolResult',
          toolCallId: 'call_read',
          toolName: 'read_file',
          content: [{ type: 'text', text: 'The notes, in full.' }],
          isError: false,
        },
      ]),
    );
    const onTimePoint = vi.fn();
    actions({ readContext, onTimePoint }, 'checkpoint_2', inputs(BODY_HASH));
    expect(readContext).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Assembled context' }));
    expect(readContext).toHaveBeenCalledWith('checkpoint_2');
    const context = await screen.findByRole('region', { name: 'Assembled context' });
    await waitFor(() => expect(within(context).getByText('Summarize the notes.')).toBeVisible());
    expect(within(context).getByText('The notes come first.')).toBeVisible();
    expect(within(context).getByText('Reading them.')).toBeVisible();
    expect(within(context).getByText('read_file')).toBeVisible();
    expect(within(context).getByText('The notes, in full.')).toBeVisible();
    expect(screen.queryByText('Instructions')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'This point' }));
    expect(onTimePoint).toHaveBeenCalledTimes(1);
  });

  it('has no assembled context without a checkpoint before the request, even on a line without a record', () => {
    actions({ readContext: vi.fn(), onTimePoint: vi.fn() }, null);
    expect(screen.queryByRole('button', { name: 'Assembled context' })).toBeNull();
    expect(screen.getByRole('button', { name: 'This point' })).toBeVisible();
  });

  it('says when the storage limit released the context, and when its text is no longer kept', async () => {
    const user = userEvent.setup();
    const readContext = vi.fn(async () => null);
    actions({ readContext, releasedAt: '2026-12-01T09:00:00Z' }, 'checkpoint_2');
    expect(screen.getByText('Released at the storage limit · Dec 1, 2026')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Assembled context' })).toBeNull();
    expect(readContext).not.toHaveBeenCalled();
    cleanup();
    actions({ readContext }, 'checkpoint_2');
    await user.click(screen.getByRole('button', { name: 'Assembled context' }));
    await waitFor(() => expect(screen.getByText('This text is no longer kept.')).toBeVisible());
  });
});
