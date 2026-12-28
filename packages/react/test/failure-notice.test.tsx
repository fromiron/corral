import { act, fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FailureNotice } from '../src/components/FailureNotice.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };

it.each([
  [
    'acp_start_timeout',
    'The external agent did not start in time.',
    '외부 에이전트가 제시간에 시작되지 않았습니다.',
  ],
  [
    'acp_prompt_timeout',
    'The external agent stopped responding during the request.',
    '요청을 처리하던 외부 에이전트가 응답하지 않습니다.',
  ],
  [
    'acp_worker_lost',
    'The external agent stopped unexpectedly.',
    '외부 에이전트가 예기치 않게 종료되었습니다.',
  ],
  [
    'acp_turn_failed',
    'The external agent could not finish this request.',
    '외부 에이전트가 요청을 완료하지 못했습니다.',
  ],
  [
    'termination_unconfirmed',
    'Corral could not confirm that the process stopped.',
    '프로세스가 종료됐는지 확인하지 못했습니다.',
  ],
])('localizes %s before diagnostics', (message, english, korean) => {
  const view = (locale: 'en' | 'ko') => (
    <IntlProvider locale={locale} messages={locale === 'en' ? en : ko}>
      <FailureNotice message={message} />
    </IntlProvider>
  );
  const rendered = render(view('en'));
  expect(screen.getByText(english)).toBeVisible();
  rendered.rerender(view('ko'));
  expect(screen.getByText(korean)).toBeVisible();
  expect(rendered.container.querySelector('details')).not.toHaveAttribute('open');
});

it.each([en, ko])('keeps recorded denials distinct from a cancelled legacy turn', (messages) => {
  const locale = messages === en ? 'en' : 'ko';
  const { rerender } = render(
    <IntlProvider locale={locale} messages={messages}>
      <FailureNotice code="CAPABILITY_DENIED" message="request refused" />
    </IntlProvider>,
  );
  expect(screen.getByText(messages.Failure.code.CAPABILITY_DENIED)).toBeVisible();
  rerender(
    <IntlProvider locale={locale} messages={messages}>
      <FailureNotice cancelled message="ACP turn did not complete" />
    </IntlProvider>,
  );
  expect(screen.getByText(messages.Failure.cancelled)).toBeVisible();
  expect(screen.queryByText(messages.Failure.external.failed)).toBeNull();
});

it.each([en, ko])(
  'shows the saved history and the manual action when session summarization fails',
  (messages) => {
    render(
      <IntlProvider locale={messages === en ? 'en' : 'ko'} messages={messages}>
        <FailureNotice message="the conversation summary could not be prepared" />
      </IntlProvider>,
    );
    expect(screen.getByText(messages.Failure.worker.CONVERSATION_SUMMARY)).toBeVisible();
    expect(screen.getByText(messages.Failure.recovery.WORKER_CONVERSATION_SUMMARY)).toBeVisible();
  },
);

it.each([en, ko])('distinguishes input that never fit from a failed summary', (messages) => {
  render(
    <IntlProvider locale={messages === en ? 'en' : 'ko'} messages={messages}>
      <FailureNotice message="required input exceeds the model input limit" />
    </IntlProvider>,
  );
  expect(screen.getByText(messages.Failure.worker.REQUIRED_INPUT)).toBeVisible();
  expect(screen.getByText(messages.Failure.recovery.WORKER_REQUIRED_INPUT)).toBeVisible();
  expect(screen.queryByText(messages.Failure.worker.CONVERSATION_SUMMARY)).not.toBeInTheDocument();
});

it.each(['en', 'ko'] as const)(
  'explains cancellation before collapsed diagnostics (%s)',
  (locale) => {
    const { container } = render(
      <IntlProvider locale={locale} messages={locale === 'en' ? en : ko}>
        <FailureNotice message="TARGET_TERMINAL: scope cancelled" cancelled />
      </IntlProvider>,
    );
    expect(
      screen.getByText(locale === 'en' ? 'This step was cancelled.' : '이 단계는 취소되었습니다.'),
    ).toBeVisible();
    expect(container.querySelector('details')).not.toHaveAttribute('open');
    expect(container.querySelector('details code')).toHaveTextContent(
      'TARGET_TERMINAL: scope cancelled',
    );
  },
);

it('shows a safe missing-target reason from the recorded code', () => {
  render(
    <IntlProvider locale="en" messages={en}>
      <FailureNotice code="TARGET_NOT_FOUND" message="the folder is unavailable" />
    </IntlProvider>,
  );
  expect(screen.getByText('The requested file, folder, or target is unavailable.')).toBeVisible();
});

it('explains the legacy scope-cancelled settlement without showing its code by default', () => {
  render(
    <IntlProvider locale="en" messages={en}>
      <FailureNotice message="TARGET_TERMINAL: scope cancelled" />
    </IntlProvider>,
  );
  expect(
    screen.getByText(
      'The target has ended or was cancelled, so this request could not be applied.',
    ),
  ).toBeVisible();
});

it.each([
  ['HTTP 401 (AUTH)', 'The model provider rejected the credentials.'],
  ['HTTP 429 (RATE_LIMIT)', 'The model provider is limiting requests.'],
  ['HTTP 503 (SERVER)', 'The model provider is temporarily unavailable.'],
  ['TRANSPORT', 'The model provider could not be reached.'],
  ['CONNECTION_LOST', 'The connection to the model server closed before a reply arrived.'],
  ['NO_ANSWER', 'The model server replied without a model answer.'],
  ['NO_RESPONSE', 'The model server did not respond.'],
])('explains the sanitized provider failure %s without requiring diagnostics', (reason, label) => {
  render(
    <IntlProvider locale="en" messages={en}>
      <FailureNotice message={`the model request failed: ${reason}`} />
    </IntlProvider>,
  );
  expect(screen.getByText(label)).toBeVisible();
});

it('keeps a Korean recovery action visible while retaining the safe diagnostic in a fold', () => {
  const { container } = render(
    <IntlProvider locale="ko" messages={ko}>
      <FailureNotice message="the model request failed: HTTP 401 (AUTH)" />
    </IntlProvider>,
  );
  expect(screen.getByText('모델 제공자가 인증 정보를 거부했습니다.')).toBeVisible();
  expect(
    screen.getByText('설정 → 모델에서 다시 연결하거나 API 키를 바꾼 뒤 재시도하세요.'),
  ).toBeVisible();
  expect(container.querySelector('details')).not.toHaveAttribute('open');
});

it('does not treat arbitrary diagnostic text as a trusted provider classification', () => {
  const { container } = render(
    <IntlProvider locale="en" messages={en}>
      <FailureNotice message="raw response AUTH HTTP 401" />
    </IntlProvider>,
  );
  expect(screen.queryByText(en.Failure.provider.AUTH)).toBeNull();
  // A cause it cannot name adds no sentence; the closed diagnostics hold the recorded text.
  expect(container.querySelector('p')).toBeNull();
  expect(container.querySelector('details')).not.toHaveAttribute('open');
  expect(container.querySelector('details code')).toHaveTextContent('raw response AUTH HTTP 401');
});

it.each(['CONNECTION_LOST', 'NO_ANSWER', 'NO_RESPONSE'] as const)(
  'says what to do next after %s, in Korean too',
  (cause) => {
    render(
      <IntlProvider locale="ko" messages={ko}>
        <FailureNotice message={`the model request failed: ${cause}`} />
      </IntlProvider>,
    );
    expect(screen.getByText(ko.Failure.provider[cause])).toBeVisible();
    expect(screen.getByText(ko.Failure.recovery[cause])).toBeVisible();
  },
);

it.each([
  ['en', 'the model worker stopped unexpectedly (exit 1)', 'STOPPED'],
  ['ko', 'the model worker stopped unexpectedly (killed)', 'STOPPED'],
  [
    'en',
    'Error: the model worker could not start: Linux worker isolation requires bubblewrap; no fallback was started',
    'UNSTARTED',
  ],
  ['ko', 'Error: the model worker could not start: sandbox mount is too broad', 'UNSTARTED'],
] as const)(
  'tells a worker failure apart from a model request failure (%s: %s)',
  (locale, message, kind) => {
    const messages = locale === 'en' ? en : ko;
    for (const open of [false, true]) {
      const { container, unmount } = render(
        <IntlProvider locale={locale} messages={messages}>
          <FailureNotice message={message} open={open} />
        </IntlProvider>,
      );
      expect(screen.getByText(messages.Failure.worker[kind])).toBeVisible();
      expect(screen.getByText(messages.Failure.recovery[`WORKER_${kind}`])).toBeVisible();
      expect(container.querySelector('details code')).toHaveTextContent(message);
      expect(container.querySelector('details')?.hasAttribute('open')).toBe(open);
      unmount();
    }
  },
);

it('does not take text that only mentions a worker failure as one', () => {
  for (const message of [
    'Error: the provider said the model worker could not start',
    'the model worker stopped unexpectedly (because the provider said so)',
  ]) {
    const { container, unmount } = render(
      <IntlProvider locale="en" messages={en}>
        <FailureNotice message={message} />
      </IntlProvider>,
    );
    expect(container.querySelector('p')).toBeNull();
    unmount();
  }
});

describe.each([
  ['en', en],
  ['ko', ko],
] as const)('copying the diagnostics (%s)', (locale, messages) => {
  const recorded = 'CAPABILITY_DENIED: request refused';
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
    Reflect.deleteProperty(document, 'execCommand');
  });
  const notice = (message = 'request refused') => (
    <IntlProvider locale={locale} messages={messages}>
      <FailureNotice code="CAPABILITY_DENIED" message={message} open />
    </IntlProvider>
  );
  const show = (writeText: () => Promise<void>, execCommand?: () => boolean) => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    if (execCommand)
      Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    return render(notice());
  };
  const press = () => act(async () => void fireEvent.click(screen.getByRole('button')));
  const named = (key: 'copyDiagnostics' | 'diagnosticsCopied') =>
    screen.queryByRole('button', { name: messages.Failure[key] });
  const denied = () => Promise.reject(new Error('denied'));

  it('copies the text it shows, code included, and offers a changed text again', async () => {
    const writeText = vi.fn(async () => {});
    const { rerender } = show(writeText);
    await press();
    expect(writeText).toHaveBeenCalledWith(recorded);
    expect(named('diagnosticsCopied')).toBeVisible();
    rerender(notice('another refusal'));
    expect(named('copyDiagnostics')).toBeVisible();
  });

  it('copies through the selection when the clipboard is denied, then clears it', async () => {
    let selected = '';
    show(denied, () => {
      selected = String(window.getSelection());
      return true;
    });
    await press();
    expect(selected).toBe(recorded);
    expect(String(window.getSelection())).toBe('');
    expect(named('diagnosticsCopied')).toBeVisible();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['refuses', () => false],
    [
      'throws',
      () => {
        throw new Error('disabled');
      },
    ],
  ])('leaves the text selected when the fallback %s, until the text changes', async (_, copy) => {
    const { rerender } = show(denied, copy);
    await press();
    expect(screen.getByRole('status')).toHaveTextContent(messages.Failure.diagnosticsCopyFailed);
    expect(named('copyDiagnostics')).toBeVisible();
    expect(String(window.getSelection())).toBe(recorded);
    rerender(notice('another refusal'));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
