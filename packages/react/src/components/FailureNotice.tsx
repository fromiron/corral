import type { ErrorCode } from '@corral/contracts';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';

const acpReasons = new Map([
  ['acp_read_only_required', 'readOnlyRequired'],
  ['acp_setting_unconfirmed', 'settingUnconfirmed'],
  ['acp_start_timeout', 'startTimeout'],
  ['acp_prompt_timeout', 'promptTimeout'],
  ['acp_worker_lost', 'workerLost'],
  ['acp_turn_failed', 'failed'],
  ['ACP turn did not complete', 'failed'],
  ['termination_unconfirmed', 'unconfirmed'],
]);

/**
 * Recorded diagnostics remain available without becoming the primary user explanation. `open`
 * leads with the recorded reason instead: its sentence with the recorded text shown beneath it,
 * or, when the cause has no sentence, the recorded text verbatim under a localized label. The
 * server's own words are never made the headline.
 */
export function FailureNotice({
  message,
  code,
  cancelled = false,
  open = false,
  diagnostics,
}: {
  message: string;
  code?: ErrorCode | null;
  cancelled?: boolean;
  open?: boolean;
  diagnostics?: ReactNode;
}) {
  const t = useTranslations('Failure');
  // Older simulated settlements stored this fixed cancellation diagnostic without a code field.
  const reasonCode =
    code ?? (message === 'TARGET_TERMINAL: scope cancelled' ? 'TARGET_TERMINAL' : null);
  const provider =
    !cancelled &&
    /^the model request failed: (?:HTTP [1-5]\d{2} \()?((?:AUTH|QUOTA|RATE_LIMIT|CONTEXT_OVERFLOW|SERVER|TRANSPORT|CANCELLED|CONNECTION_LOST|NO_ANSWER|NO_RESPONSE))(?:\))?$/.exec(
      message,
    )?.[1];
  const worker = cancelled
    ? null
    : message === 'required input exceeds the model input limit'
      ? 'REQUIRED_INPUT'
      : message === 'the conversation summary could not be prepared'
        ? 'CONVERSATION_SUMMARY'
        : /^the model worker stopped unexpectedly \((?:killed|exit \d+)\)$/.test(message)
          ? 'STOPPED'
          : /^(?:Error: )?the model worker could not start: /.test(message)
            ? 'UNSTARTED'
            : null;
  // A failure of unknown cause adds no sentence: its Diagnostics hold the recorded reason.
  const acp = acpReasons.get(message);
  const known = cancelled
    ? 'cancelled'
    : acp
      ? `external.${acp}`
      : provider
        ? `provider.${provider}`
        : worker
          ? `worker.${worker}`
          : reasonCode && t.has(`code.${reasonCode}`)
            ? `code.${reasonCode}`
            : null;
  const recovery = provider ?? (worker ? `WORKER_${worker}` : null);
  if (open && !known)
    return (
      <div className="w-full text-caption">
        <p className="text-danger">{t('recorded')}</p>
        <p className="mt-1 select-text text-foreground wrap-anywhere">
          {code ? `${code}: ` : ''}
          {message}
        </p>
      </div>
    );
  return (
    <div className="w-full text-caption">
      {known ? (
        <p className={cancelled ? 'text-muted-foreground' : 'text-danger'}>{t(known)}</p>
      ) : null}
      {recovery ? <p className="mt-1 text-muted-foreground">{t(`recovery.${recovery}`)}</p> : null}
      {diagnostics ?? (
        <details
          open={open || undefined}
          className={`text-muted-foreground ${known ? 'mt-1' : ''}`}
        >
          <summary className="cursor-pointer">{t('diagnostics')}</summary>
          <code className="select-text whitespace-pre-wrap break-words">
            {code ? `${code}: ` : ''}
            {message}
          </code>
        </details>
      )}
    </div>
  );
}
