import type { ApprovalView } from '@corral/core';
import {
  type KeyboardEvent,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { Eye, EyeOff } from '../icons.ts';
import type { RunSessionStore, SecretResponse } from '../run/session.ts';
import { shellNames } from './ApprovalPanel.tsx';
import { useFreshDecisions } from './freshDecisions.ts';
import { AgentCard, AgentStatusIcon, Banner, BannerTitle, Button, Input } from './index.ts';
import {
  RequestCardFoot,
  RequestCardHead,
  RequestPageContext,
  requestCard,
} from './RequestCard.tsx';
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
  const executions = useStore(session, (s) => s.projection?.executions);
  const roleOf = (executionId: string | undefined) =>
    executionId ? (executions?.[executionId]?.name ?? null) : null;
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
  const page = useContext(RequestPageContext);
  const id = useId();
  const request = approval.secretRequest;
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [sending, setBusy] = useState(false);
  const busy = sending || Boolean(page?.held);
  const [refusal, setRefusal] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const slots = useRef<(HTMLInputElement | null)[]>([]);
  const pass = useRef<HTMLButtonElement>(null);
  const [retry, setRetry] = useState(0);
  const retried = useRef(0);
  const firstSlot = useCallback(
    (node: HTMLInputElement | null) => {
      slots.current[0] = node;
      if (!node || !retry || retried.current === retry) return;
      retried.current = retry;
      node.focus({ preventScroll: true });
    },
    [retry],
  );
  const filled = request.envSlots.every((slot) => values[slot]);
  const advance = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    if (event.repeat) return;
    const order = [...request.envSlots.keys()].map(
      (step) => (index + 1 + step) % request.envSlots.length,
    );
    const empty = order.find((at) => !values[request.envSlots[at] ?? '']);
    if (empty === undefined) pass.current?.focus();
    else slots.current[empty]?.focus();
  };
  const send = async (response: SecretResponse) => {
    if (busy) return;
    setValues({});
    setRevealed({});
    setBusy(true);
    setRefusal(null);
    const here = card.current;
    const focused = Boolean(here?.contains(document.activeElement));
    const chat = here?.closest('[data-chat-view]') ?? null;
    const place = here?.closest('[data-pending-tray]') ?? here?.closest('[data-run-response]');
    const stillHere = () =>
      focused &&
      (document.activeElement === document.body || here?.contains(document.activeElement));
    const refuse = (code: unknown, message: string) => {
      if (noLongerCurrent(code)) return setRefusal(t('noLongerCurrent'));
      setRefusal(ta('refused', { message }));
      if (stillHere()) setRetry((count) => count + 1);
    };
    try {
      const receipt = await session.getState().respondToSecret(approval.approvalId, response);
      if (receipt.error) refuse(receipt.error.code, receipt.error.message);
      else if (stillHere()) nextResponseTarget(place, chat, here)?.focus({ preventScroll: true });
    } catch (failure) {
      refuse(
        (failure as { code?: unknown } | null)?.code,
        failure instanceof Error ? failure.message : String(failure),
      );
    } finally {
      setBusy(false);
    }
  };
  const one = request.envSlots.length === 1;
  const inSource = request.workspaceKind === 'project_folder';
  const root = ta(inSource ? 'toolSummary.sourceFolder' : 'toolSummary.workingCopyRoot');
  const place = request.cwd === '.' ? root : inSource ? `${root} › ${request.cwd}` : request.cwd;
  return (
    <AgentCard
      data-request-card
      ref={card}
      role="article"
      aria-labelledby={`${id}-title`}
      data-approval={approval.approvalId}
      hidden={!!page && (page.kind !== 'approval' || page.id !== approval.approvalId)}
      className="text-caption"
    >
      <RequestCardHead title={title} titleId={`${id}-title`} />
      <div data-request-body className={requestCard.body}>
        {request.reason ? (
          <p className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
            {request.reason}
          </p>
        ) : null}
        <p className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-2 font-mono">
          {`${request.envSlots.join(', ')} → ${request.commandPreview}`}
          <span className="text-muted-foreground">
            {` · ${shellNames[request.shell] ?? request.shell} · ${place}`}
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
                    ref={
                      index === 0
                        ? firstSlot
                        : (node: HTMLInputElement | null) => {
                            slots.current[index] = node;
                          }
                    }
                    onKeyDown={(event) => advance(event, index)}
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
            ref={pass}
            variant="primary"
            data-approval-action="primary"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.repeat) event.preventDefault();
            }}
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
