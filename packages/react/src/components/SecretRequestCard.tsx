import type { ApprovalView } from '@corral/core';
import { useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { Eye, EyeOff } from '../icons.ts';
import type { RunSessionStore, SecretResponse } from '../run/session.ts';
import { shellNames } from './ApprovalPanel.tsx';
import { useFreshDecisions } from './freshDecisions.ts';
import { AgentCard, AgentStatusIcon, Banner, BannerTitle, Button, Input } from './index.ts';
import { RequestCardFoot, RequestCardHead, requestCard } from './RequestCard.tsx';
import { nextResponseTarget } from './responseFocus.ts';

type SecretApproval = ApprovalView & {
  secretRequest: NonNullable<ApprovalView['secretRequest']>;
};

const isSecret = (approval: ApprovalView): approval is SecretApproval =>
  approval.tool?.purpose === 'secret' && Boolean(approval.secretRequest);

const noLongerCurrent = (code: unknown) => code === 'REVISION_CONFLICT';

export function SecretRequestCard({
  session,
  readOnly = false,
}: {
  session: RunSessionStore;
  readOnly?: boolean;
}) {
  const t = useTranslations('SecretRequest');
  const all = useStore(session, (s) => s.projection?.approvals);
  const nodes = useStore(session, (s) => s.definition?.nodes);
  const executions = useStore(session, (s) => s.projection?.executions);
  const roleOf = (executionId: string | undefined) => {
    const nodeId = executionId ? executions?.[executionId]?.nodeId : undefined;
    return nodeId ? (nodes?.find((node) => node.id === nodeId)?.label ?? null) : null;
  };
  const fresh = useFreshDecisions(session, 'approval');
  const secrets = useMemo(() => Object.values(all ?? {}).filter(isSecret), [all]);
  const waiting = secrets.filter((approval) => approval.status === 'pending');
  const answered = secrets.filter(
    (approval) => approval.secretResponse && fresh(approval.approvalId),
  );
  if (!waiting.length && !answered.length) return null;
  return (
    <div className="flex flex-col gap-2">
      {answered.map((approval) => (
        <p
          key={approval.approvalId}
          className="flex items-center gap-1.5 text-caption text-muted-foreground"
        >
          <AgentStatusIcon
            status={approval.secretResponse?.outcome === 'provided' ? 'done' : 'stopped'}
            size={12}
          />
          {t(approval.secretResponse?.outcome === 'provided' ? 'passed' : 'declined')}
        </p>
      ))}
      {waiting.map((approval) => {
        const role = roleOf(approval.tool?.executionId);
        return (
          <SecretCard
            key={`${approval.approvalId}:${approval.secretRequest.revision}`}
            session={session}
            approval={approval}
            title={role ? t('titleOf', { role }) : t('title')}
            readOnly={readOnly}
          />
        );
      })}
    </div>
  );
}

function SecretCard({
  session,
  approval,
  title,
  readOnly,
}: {
  session: RunSessionStore;
  approval: SecretApproval;
  title: string;
  readOnly: boolean;
}) {
  const t = useTranslations('SecretRequest');
  const ta = useTranslations('Approvals');
  const id = useId();
  const request = approval.secretRequest;
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const filled = request.envSlots.every((slot) => values[slot]);
  const send = async (response: SecretResponse) => {
    setValues({});
    setRevealed({});
    setBusy(true);
    setRefusal(null);
    const here = card.current;
    const focused = Boolean(here?.contains(document.activeElement));
    const chat = here?.closest('[data-chat-view]') ?? null;
    const place = here?.closest('[data-pending-tray]') ?? here?.closest('[data-run-response]');
    try {
      const receipt = await session.getState().respondToSecret(approval.approvalId, response);
      if (receipt.error)
        setRefusal(
          noLongerCurrent(receipt.error.code)
            ? t('noLongerCurrent')
            : ta('refused', { message: receipt.error.message }),
        );
      else if (
        focused &&
        (document.activeElement === document.body || here?.contains(document.activeElement))
      )
        nextResponseTarget(place, chat, here)?.focus({ preventScroll: true });
    } catch (failure) {
      setRefusal(
        noLongerCurrent((failure as { code?: unknown } | null)?.code)
          ? t('noLongerCurrent')
          : ta('refused', {
              message: failure instanceof Error ? failure.message : String(failure),
            }),
      );
    } finally {
      setBusy(false);
    }
  };
  const one = request.envSlots.length === 1;
  return (
    <AgentCard
      ref={card}
      role="article"
      aria-labelledby={`${id}-title`}
      data-approval={approval.approvalId}
      className="text-caption"
    >
      <RequestCardHead title={title} titleId={`${id}-title`} />
      <div className={requestCard.body}>
        {request.reason ? (
          <p className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {request.reason}
          </p>
        ) : null}
        <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-2 font-mono">
          {`${request.envSlots.join(', ')} → ${request.commandPreview}`}
          <span className="text-muted-foreground">
            {` · ${shellNames[request.shell] ?? request.shell} · ${request.cwd === '.' ? ta('toolSummary.workingCopyRoot') : request.cwd}`}
          </span>
        </p>
        {readOnly ? null : (
          <>
            <p className="text-muted-foreground">{t('notice')}</p>
            {request.envSlots.map((slot, index) => (
              <div key={slot} className="flex flex-col gap-1">
                <label htmlFor={`${id}-${index}`} className={one ? undefined : 'font-mono'}>
                  {one ? t('value') : slot}
                </label>
                <div className="flex items-center gap-1">
                  <Input
                    id={`${id}-${index}`}
                    type={revealed[slot] ? 'text' : 'password'}
                    value={values[slot] ?? ''}
                    onChange={(event) =>
                      setValues((current) => ({ ...current, [slot]: event.target.value }))
                    }
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    disabled={busy}
                    className="min-w-0 flex-1 font-mono"
                  />
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t('show')}
                    aria-pressed={Boolean(revealed[slot])}
                    onClick={() =>
                      setRevealed((current) => ({ ...current, [slot]: !current[slot] }))
                    }
                  >
                    {revealed[slot] ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                  </Button>
                </div>
              </div>
            ))}
            {refusal ? (
              <Banner role="alert" status="error">
                <BannerTitle>{refusal}</BannerTitle>
              </Banner>
            ) : null}
          </>
        )}
      </div>
      {readOnly ? null : (
        <RequestCardFoot>
          <Button
            variant="secondary"
            data-approval-action="decline"
            disabled={busy}
            onClick={() => void send({ decision: 'decline' })}
          >
            {t('decline')}
          </Button>
          <Button
            variant="primary"
            data-approval-action="primary"
            disabled={busy || !filled}
            onClick={() =>
              void send({
                decision: 'provide',
                values: Object.fromEntries(
                  request.envSlots.map((slot) => [slot, values[slot] ?? '']),
                ),
              })
            }
          >
            {t('pass')}
          </Button>
        </RequestCardFoot>
      )}
    </AgentCard>
  );
}
