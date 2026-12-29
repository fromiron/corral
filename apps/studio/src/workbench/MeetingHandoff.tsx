import type { MeetingView } from '@corral/contracts';
import { Button, fontWeights } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { HandoffRow } from './HandoffRow.tsx';
import { type MeetingHandoffs, refreshHandoffs, useMeetingHandoffs } from './meetingHandoffs.ts';
import { reveal } from './reviewNavigation.ts';

export interface HandoffFocus {
  key: string;
  commandId: string;
  item?: string | undefined;
}

export function HandoffList({
  sessionId,
  handoffs,
  meeting,
  focus,
  limit,
}: {
  sessionId: string;
  handoffs: MeetingHandoffs;
  meeting?: MeetingView | undefined;
  focus?: HandoffFocus | null | undefined;
  limit?: number | undefined;
}) {
  const t = useTranslations('MeetingsHandoff');
  const focused = useRef<string | null>(null);
  const { receipts, readError, error, busy, act } = handoffs;
  const bring = (node: HTMLElement | null) => {
    if (!node || !focus || focused.current === focus.key) return;
    focused.current = focus.key;
    reveal(node);
    node.focus({ preventScroll: true });
  };
  const [all, setAll] = useState(false);
  const latest = receipts.slice(0, limit);
  const shown =
    all || (focus && !latest.some((item) => item.commandId === focus.commandId))
      ? receipts
      : latest;
  const decisions = new Set(receipts.map((item) => item.decisionVersionId)).size;
  return (
    <>
      {receipts.length ? (
        <ul className="flex min-w-0 flex-col divide-y divide-border-subtle rounded-xl border border-border-subtle bg-card">
          {shown.map((receipt) => {
            const here = focus?.commandId === receipt.commandId ? focus : null;
            return (
              <HandoffRow
                key={receipt.commandId}
                receipt={receipt}
                outgoing={receipt.sourceSessionId === sessionId}
                meeting={meeting}
                namesDecision={decisions > 1}
                busy={busy}
                rowRef={here && !here.item ? bring : undefined}
                focusItem={here?.item}
                itemRef={here?.item ? bring : undefined}
                onAct={(action, askedId) => void act(receipt, action, askedId)}
              />
            );
          })}
        </ul>
      ) : null}
      {shown.length < receipts.length ? (
        <Button
          variant="ghost"
          className="self-start"
          data-all-handoffs
          onClick={() => setAll(true)}
        >
          {t('showAll', { count: receipts.length })}
        </Button>
      ) : null}
      {readError ? (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-destructive wrap-anywhere">
            {readError}
          </p>
          <Button variant="ghost" onClick={refreshHandoffs}>
            {t('reload')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive wrap-anywhere">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function MeetingHandoffLinks({ sessionId }: { sessionId: string }) {
  const handoffs = useMeetingHandoffs(sessionId);
  const t = useTranslations('MeetingsHandoff');
  if (!handoffs.receipts.length && !handoffs.error && !handoffs.readError) return null;
  return (
    <section className="flex min-w-0 flex-col gap-3 text-body" aria-label={t('history')}>
      <h2 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('history')}
      </h2>
      <HandoffList sessionId={sessionId} handoffs={handoffs} />
    </section>
  );
}
