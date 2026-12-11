import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { RequestLine } from '../src/components/RequestInputs.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import type { RequestInputs } from '../src/run/request-inputs.ts';

// docs/specs/features/request-inputs.md: the request line and what it opens.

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
    step: null,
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
      <RequestLine entry={entry} inputs={value} projection={null} readSkillBody={read} />
    </IntlProvider>,
  );
  return read;
}

describe('RequestLine', () => {
  it('says on the closed line only what this request carried first, and opens to instructions, skills and material', async () => {
    const user = userEvent.setup();
    const read = show(inputs(await hashOf(BODY)));
    const line = screen.getByRole('button', { name: /Request 2/ });
    expect(line).toHaveTextContent('with your instruction');
    expect(line).toHaveTextContent('1 skill body');
    expect(line).toHaveTextContent('~15.8k tokens');
    expect(read).not.toHaveBeenCalled();
    await user.click(line);
    expect(
      screen.getByText(
        'Since request 1: 1 new instruction · 1 skill body · messages +1.2k tokens · Current state changed',
      ),
    ).toBeVisible();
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
