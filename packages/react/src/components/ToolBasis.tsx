import type { RunEvent } from '@corral/contracts';
import { createContext, type ReactNode, useContext } from 'react';
import { useTranslations } from 'use-intl';
import type { TranscriptEntry } from '../run/transcript.ts';

type Tool = Extract<TranscriptEntry, { kind: 'tool' }>;

export const RunNumberContext = createContext<(runId: string) => number | null>(() => null);

export function useToolName() {
  const t = useTranslations('Turn');
  return (name: string) => (t.has(`tool.${name}`) ? t(`tool.${name}`) : name);
}

const REASONS = new Set([
  'policy_denied',
  'approval_declined',
  'mode_restricted',
  'trust_required',
  'skipped_untrusted',
  'needs_working_copy',
  'invalid_arguments',
  'tool_refused',
  'tool_target_changed',
  'tool_capacity',
  'tool_cancelled',
  'tool_timeout',
  'tool_failed',
  'input_refused',
  'input_response_failed',
  'input_cancelled',
  'input_timeout',
  'check_not_started',
  'check_capacity',
  'termination_unconfirmed',
  'service_unconfirmed',
]);

export function useToolBasis() {
  const t = useTranslations('Permission');
  const runNumber = useContext(RunNumberContext);
  const known = (tool: Tool) =>
    tool.detail && REASONS.has(tool.detail) ? t(`reason.${tool.detail}`) : null;
  return {
    status: (tool: Tool, status: string) => {
      const reason = tool.asking ? null : known(tool);
      const said =
        tool.status === 'blocked' ||
        (tool.status === 'cancelled' && tool.detail === 'tool_cancelled');
      return [
        tool.asking ? t('asking') : tool.status === 'blocked' ? (reason ?? status) : status,
        said ? null : reason,
        tool.basis ? t(`basis.${tool.basis.kind}`) : null,
      ]
        .filter(Boolean)
        .join(' · ');
    },
    saysWhy: (tool: Tool) => Boolean(tool.detail && REASONS.has(tool.detail)),
    detail: (tool: Tool): ReactNode => {
      const { basis, reviewed } = tool;
      if (!basis && !reviewed) return null;
      const number = basis?.kind === 'conversation_grant' ? runNumber(basis.originRunId) : null;
      return (
        <div data-tool-basis="" className="flex flex-col gap-0.5">
          {basis ? (
            <p>
              {basis.kind === 'conversation_grant'
                ? number
                  ? t('detail.conversation_grant', { number })
                  : t('detail.conversation_grantEarlier')
                : basis.kind === 'rule'
                  ? t('detail.rule', {
                      rules: basis.matches
                        .map(
                          (match) =>
                            match.displayText ??
                            t('detail.ruleAt', {
                              policy: match.policyIndex + 1,
                              rule: match.ruleIndex + 1,
                            }),
                        )
                        .join(', '),
                    })
                  : basis.kind === 'approval' && basis.scope === 'conversation'
                    ? t('detail.approvalConversation')
                    : t(`detail.${basis.kind}`)}
            </p>
          ) : null}
          {reviewed ? <p>{t(`reviewed.${reviewed}`)}</p> : null}
        </div>
      );
    },
  };
}

export function RunPermission({
  events,
  className,
}: {
  events: readonly RunEvent[];
  className?: string;
}) {
  const t = useTranslations('Permission');
  const modes = useTranslations('Composer.permissionMode');
  const started = events.find((event) => event.type === 'run.started')?.payload;
  if (!started?.permissionMode) return null;
  return (
    <p data-run-permission="" className={className}>
      <span className="text-muted-foreground">{t('label')}</span> {modes(started.permissionMode)} ·{' '}
      {t(`source.${started.permissionModeSource}`)}
    </p>
  );
}
