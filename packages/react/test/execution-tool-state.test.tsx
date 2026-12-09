import { ToolBlockedReason, ToolFinishedReason } from '@corral/contracts';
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
              {
                ...call('named_rule', 'web_fetch'),
                basis: {
                  kind: 'rule',
                  matches: [{ policyIndex: 0, ruleIndex: 0, displayText: 'web_fetch(url^=…)' }],
                },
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
            ["This run's harness allowed it: web_fetch(url^=…)."],
          ]
        : [
            ['실행 #2의 허용을 따랐습니다.', '검토한 내용 · 저장소'],
            ['앞선 실행의 허용을 따랐습니다.'],
            ['이 실행의 하네스가 허용했습니다: 정책 1의 규칙 2.'],
            ['이 실행의 하네스가 허용했습니다: web_fetch(url^=…).'],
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

it('says why a call ended once, on its line, and never the recorded value: a known reason, an unknown code, an old record', () => {
  const { container } = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <ExecutionToolGroup
        tools={[
          { ...call('late', 'run_command'), status: 'failed', detail: 'tool_timeout' },
          { ...call('declined', 'write_file'), status: 'blocked', detail: 'approval_declined' },
          { ...call('stopped', 'web_fetch'), status: 'cancelled', detail: 'tool_cancelled' },
          { ...call('new', 'search'), status: 'blocked', detail: 'reason_of_a_later_version' },
          { ...call('old', 'read_file'), status: 'failed', detail: 'ENOENT: no such file' },
          { ...call('asked', 'read_document'), status: 'requested', asking: true },
        ]}
      />
    </IntlProvider>,
  );
  const line = (name: RegExp) => screen.getByRole('button', { name }).textContent ?? '';
  expect(line(/^run_command/)).toContain(
    `${messages.Transcript.tool.failed} · ${messages.Permission.reason.tool_timeout}`,
  );
  expect(line(/^write_file/)).toContain(messages.Permission.reason.approval_declined);
  expect(line(/^write_file/)).not.toContain(messages.Transcript.tool.blocked);
  expect(line(/^web_fetch/).split(messages.Transcript.tool.cancelled)).toHaveLength(2);
  expect(line(/^search/)).toContain(messages.Transcript.tool.blocked);
  expect(line(/^read_file/)).toContain(messages.Transcript.tool.failed);
  expect(line(/^read_document/)).toContain(messages.Permission.asking);
  for (const row of screen.getAllByRole('button')) fireEvent.click(row);
  const said = (text: string) => {
    const shown = container.cloneNode(true) as HTMLElement;
    for (const announced of shown.querySelectorAll('[role="status"]')) announced.remove();
    return (shown.textContent ?? '').split(text).length - 1;
  };
  expect(said(messages.Permission.reason.tool_timeout)).toBe(1);
  expect(said(messages.Permission.reason.approval_declined)).toBe(1);
  expect(said(messages.Transcript.toolReason.other)).toBe(2);
  expect(container).not.toHaveTextContent('ENOENT');
  expect(container).not.toHaveTextContent('tool_timeout');
  expect(container).not.toHaveTextContent('reason_of_a_later_version');
});

it.each([true, false])(
  'a call the person declined is theirs to stop, not a failure (own basis line: %s)',
  (ownBasis) => {
    const { container } = render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <ExecutionToolGroup
          ownBasis={ownBasis}
          tools={[
            { ...call('declined', 'run_command'), status: 'blocked', detail: 'approval_declined' },
            { ...call('refused', 'write_file'), status: 'blocked', detail: 'policy_denied' },
          ]}
        />
      </IntlProvider>,
    );
    const declined = screen.getByRole('button', { name: /^run_command/ });
    expect(declined).toHaveTextContent(messages.Permission.reason.approval_declined);
    expect(declined).not.toHaveTextContent(messages.Transcript.tool.blocked);
    expect(container).toHaveTextContent(
      messages.Transcript.tools.failedCount.replace('{count}', '1'),
    );
    fireEvent.click(declined);
    const shown = container.cloneNode(true) as HTMLElement;
    for (const announced of shown.querySelectorAll('[role="status"]')) announced.remove();
    expect(
      (shown.textContent ?? '').split(messages.Permission.reason.approval_declined),
    ).toHaveLength(2);
  },
);

it.each([...new Set([...ToolBlockedReason.options, ...ToolFinishedReason.options])])(
  'a call that ended on %s says so on its line in both languages',
  (reason) => {
    for (const words of [messages, ko]) {
      const said = (words.Permission.reason as Record<string, string>)[reason] as string;
      expect(said).toBeTruthy();
      const view = render(
        <IntlProvider locale={words === ko ? 'ko' : 'en'} messages={words} timeZone="UTC">
          <ExecutionToolGroup
            tools={[{ ...call('ended', 'run_command'), status: 'failed', detail: reason }]}
          />
        </IntlProvider>,
      );
      expect(view.getByRole('button', { name: /^run_command/ })).toHaveTextContent(said);
      expect(view.container).not.toHaveTextContent(reason);
      view.unmount();
    }
  },
);
