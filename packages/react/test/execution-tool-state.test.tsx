import { fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it } from 'vitest';
import { ExecutionToolGroup } from '../src/components/ExecutionTranscript.tsx';
import { RunNumberContext } from '../src/components/ToolBasis.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

it.each([
  { status: 'waiting' as const, label: 'Paused' },
  { status: 'waiting' as const, label: 'Waiting for approval' },
  { status: 'stopped' as const, label: 'Cancelled' },
])('keeps unfinished tools $label without active animation or false success', (activityState) => {
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ExecutionToolGroup
        activityState={activityState}
        tools={[
          {
            kind: 'tool',
            seq: 1,
            toolCallId: 'pending',
            name: 'read_document',
            status: 'allowed',
            detail: null,
            resultRef: null,
            args: { path: 'source.md' },
          },
          {
            kind: 'tool',
            seq: 2,
            toolCallId: 'done',
            name: 'search',
            status: 'finished',
            detail: null,
            resultRef: null,
            args: {},
          },
        ]}
      />
    </IntlProvider>,
  );
  const pending = screen.getByRole('button', { name: /^read_document/ });
  expect(pending).toHaveTextContent(activityState.label);
  expect(pending.closest('[data-status]')).toHaveAttribute('data-status', activityState.status);
  expect(screen.getByRole('button', { name: /^search/ }).closest('[data-status]')).toHaveAttribute(
    'data-status',
    'success',
  );
  fireEvent.click(pending);
  expect(container.querySelector('.shimmer-text')).toBeNull();
  expect(container.querySelector('.pulse-soft')).toBeNull();
});

it.each([
  ['en', 'Done · Allowed for this run'],
  ['ko', '완료 · 이 실행 동안 허용됨'],
] as const)(
  'a call that passed on an approval for the run says so on its Run page row (%s)',
  (locale, status) => {
    render(
      <IntlProvider locale={locale} messages={locale === 'en' ? messages : ko} timeZone="UTC">
        <ExecutionToolGroup
          tools={[
            {
              kind: 'tool',
              seq: 1,
              toolCallId: 'first',
              name: 'run_command',
              status: 'finished',
              detail: null,
              resultRef: null,
              args: { command: 'npm test' },
            },
            {
              kind: 'tool',
              seq: 2,
              toolCallId: 'again',
              name: 'run_command',
              status: 'finished',
              detail: null,
              resultRef: null,
              args: { command: 'npm test' },
              basis: { kind: 'run_grant' },
            },
          ]}
        />
      </IntlProvider>,
    );
    const [first, again] = screen.getAllByRole('button', { name: /^run_command/ });
    expect(again).toHaveTextContent(status);
    expect(first).not.toHaveTextContent(status);
  },
);

const call = (toolCallId: string, name: string) => ({
  kind: 'tool' as const,
  seq: 1,
  toolCallId,
  name,
  status: 'finished' as const,
  detail: null,
  resultRef: null,
  args: {},
});

it.each([
  ['en', messages],
  ['ko', ko],
] as const)(
  'an opened call says what it was allowed on in words, with the run it leans on (%s)',
  (locale, words) => {
    const { container } = render(
      <IntlProvider locale={locale} messages={words} timeZone="UTC">
        <RunNumberContext.Provider value={(runId) => (runId === 'run_origin' ? 2 : null)}>
          <ExecutionToolGroup
            tools={[
              {
                ...call('granted', 'run_command'),
                basis: { kind: 'conversation_grant', originRunId: 'run_origin' },
                reviewed: 'repository',
              },
              {
                ...call('elsewhere', 'write_file'),
                basis: { kind: 'conversation_grant', originRunId: 'run_unlisted' },
              },
              {
                ...call('ruled', 'search'),
                basis: { kind: 'rule', matches: [{ policyIndex: 0, ruleIndex: 1 }] },
              },
              call('by_mode', 'read_document'),
            ]}
          />
        </RunNumberContext.Provider>
      </IntlProvider>,
    );
    for (const row of screen.getAllByRole('button')) fireEvent.click(row);
    const said = [...container.querySelectorAll('[data-tool-basis]')].map((node) =>
      [...node.querySelectorAll('p')].map((line) => line.textContent),
    );
    expect(said).toEqual(
      locale === 'en'
        ? [
            ['Reused what you allowed in Run #2.', 'Reviewed content · repository'],
            ['Reused what you allowed in an earlier run.'],
            ["This run's harness allowed it: rule 2 of policy 1."],
          ]
        : [
            ['실행 #2에서 허용한 것을 다시 썼습니다.', '검토한 내용 · 저장소'],
            ['앞선 실행에서 허용한 것을 다시 썼습니다.'],
            ['이 실행의 하네스가 허용했습니다: 정책 1의 규칙 2.'],
          ],
    );
    expect(screen.getByRole('button', { name: /^run_command/ })).toHaveTextContent(
      words.Permission.basis.conversation_grant,
    );
    const byMode = screen.getByRole('button', { name: /^read_document/ });
    for (const mark of Object.values(words.Permission.basis))
      expect(byMode).not.toHaveTextContent(mark);
    expect(container).not.toHaveTextContent('run_origin');
  },
);

it('says why a call ended in words, and never the recorded value: a known reason, an unknown code, an old record', () => {
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ExecutionToolGroup
        tools={[
          { ...call('late', 'run_command'), status: 'failed', detail: 'tool_timeout' },
          { ...call('new', 'search'), status: 'blocked', detail: 'reason_of_a_later_version' },
          { ...call('old', 'write_file'), status: 'failed', detail: 'ENOENT: no such file' },
          { ...call('asked', 'read_document'), status: 'requested', asking: true },
        ]}
      />
    </IntlProvider>,
  );
  expect(screen.getByRole('button', { name: /^run_command/ })).toHaveTextContent(
    `${messages.Transcript.tool.failed} · ${messages.Permission.reason.tool_timeout}`,
  );
  expect(screen.getByRole('button', { name: /^read_document/ })).toHaveTextContent(
    messages.Permission.asking,
  );
  for (const row of screen.getAllByRole('button')) fireEvent.click(row);
  expect(container).toHaveTextContent(messages.Transcript.toolReason.timeout);
  expect(container).toHaveTextContent(messages.Transcript.toolReason.other);
  expect(container).not.toHaveTextContent('ENOENT');
  expect(container).not.toHaveTextContent('tool_timeout');
  expect(container).not.toHaveTextContent('reason_of_a_later_version');
});
