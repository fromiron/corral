import { ToolBlockedReason, ToolFinishedReason } from '@corral/contracts';
import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { ExecutionToolGroup } from '../src/components/ExecutionTranscript.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { isPermissionReason, toolReasonSentence } from '../src/run/tool-reason.ts';

const RECORDED = [...new Set([...ToolBlockedReason.options, ...ToolFinishedReason.options])];
const CATALOGS = { en, ko } as const;

describe('the reason a tool call was blocked or did not finish', () => {
  it.each(RECORDED)('%s has a sentence in both languages', (reason) => {
    const sentence = toolReasonSentence(reason);
    if (!isPermissionReason(reason)) expect(sentence).not.toBe('other');
    for (const catalog of Object.values(CATALOGS)) {
      const text = isPermissionReason(reason)
        ? (catalog.Permission.reason as Record<string, string>)[reason]
        : (catalog.Transcript.toolReason as Record<string, string>)[sentence];
      expect(text).toBeTruthy();
      expect(text).not.toContain(reason);
    }
  });

  it.each([
    ['en', 'blocked', 'policy_denied'],
    ['ko', 'blocked', 'policy_denied'],
    ['en', 'failed', 'termination_unconfirmed'],
    ['ko', 'failed', 'termination_unconfirmed'],
    ['en', 'failed', 'the lease lease_7f3a was revoked'],
    ['ko', 'blocked', 'some_value_added_later'],
  ] as const)(
    'the row says it in words, never the recorded value (%s, %s, %s)',
    (locale, status, detail) => {
      const catalog = CATALOGS[locale];
      render(
        <IntlProvider locale={locale} messages={catalog} timeZone="UTC">
          <ExecutionToolGroup
            tools={[
              {
                kind: 'tool',
                seq: 1,
                toolCallId: 'call',
                name: 'run_command',
                status,
                detail,
                resultRef: null,
                args: { command: 'npm test' },
              },
            ]}
          />
        </IntlProvider>,
      );
      const sentence = (
        isPermissionReason(detail)
          ? (catalog.Permission.reason as Record<string, string>)[detail]
          : (catalog.Transcript.toolReason as Record<string, string>)[toolReasonSentence(detail)]
      ) as string;
      expect(screen.getAllByText(sentence, { exact: false }).length).toBeGreaterThan(0);
      expect(screen.queryByText(detail, { exact: false })).toBeNull();
    },
  );
});
