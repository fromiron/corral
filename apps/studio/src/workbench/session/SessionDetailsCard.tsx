import type { ReviewPrOrigin } from '@corral/contracts';
import {
  Button,
  Card,
  cn,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Provenance,
  SectionLabel,
  Tooltip,
} from '@corral/react/components';
import { ClipboardList, Folder, ScanEye } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useCallback, useContext, useId, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../navigation.ts';
import { sessionPresences } from '../sessionList.ts';
import { TopbarActions } from '../TopbarSlot.tsx';
import { SessionListUpdates } from '../useConversationSignals.ts';
import { useChecksVersion } from '../workspaceEvents.ts';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { resolveSessionDetailsCardLayout } from './sessionDetailsCardLayout.ts';
import { type BriefAction, type DetailsTarget, SessionWork } from './WorkEntry.tsx';

type DetailsProps = {
  sessionId: string;
  projectId: string;
  version: string;
  folder: string | undefined;
  mode: 'copy' | 'direct' | 'none' | 'loading' | 'failed';
  origin?: ReviewPrOrigin | null | undefined;
  waiting?: boolean;
  workArea: number | null;
  panelOpen: boolean;
  onOpen: (target: DetailsTarget) => void;
};

function BriefSummary({
  sessionId,
  version,
  waiting,
  enabled,
  essential,
  action,
}: Pick<DetailsProps, 'sessionId' | 'version' | 'waiting'> & {
  enabled: boolean;
  essential: boolean;
  action: BriefAction;
}) {
  const t = useTranslations('SessionDetails');
  const pr = useTranslations('PullRequests');
  const { workspaces } = useServices();
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const checks = useChecksVersion();
  const [checksAttempt, retryChecks] = useState(0);
  const [briefAttempt, retryBrief] = useState(0);
  const [decisionAttempt, retryDecisions] = useState(0);
  const activity = useWorkspaceReading(
    ['details-checks', sessionId, String(enabled)],
    JSON.stringify([checks, version, checksAttempt]),
    async () => {
      if (!enabled || !workspaces?.verifications) return null;
      const records = await workspaces.verifications(sessionId);
      return records
        .filter((r) => r.state === 'running' && !r.stale && !r.configChanged)
        .map((r) => r.commandId);
    },
    (running) => !!running?.length,
  );
  const summary = useWorkspaceReading(
    ['details-brief', sessionId, locale, String(enabled)],
    JSON.stringify([checks, version, briefAttempt, activity.value ?? []]),
    async () => {
      if (!enabled || !workspaces?.proofBrief) return null;
      const brief = await workspaces.proofBrief(sessionId, locale);
      return {
        from: brief.baseTree,
        to: brief.headTree,
        source: brief.overallProvenance,
        verdict: brief.latestVerdict,
        checks: brief.checksCompare.rows.map(({ commandId, head }) => ({
          commandId,
          verdict: head.verdict,
        })),
        captured: brief.visualCompare.pairs.length > 0,
      };
    },
  );
  const decisions = useWorkspaceReading(
    ['details-decisions', sessionId, String(enabled)],
    JSON.stringify([version, decisionAttempt]),
    async () => {
      if (!enabled || !workspaces?.decisions) return null;
      const [latest] = await workspaces.decisions(sessionId);
      if (!latest) return null;
      const { from, to, stale, decision } = latest;
      return { from, to, stale, decision };
    },
  );
  const value = summary.state === 'ready' ? summary.value : null;
  const running = activity.state === 'ready' ? activity.value : null;
  const rows = value?.checks.filter((row) => !running?.includes(row.commandId));
  const latest = decisions.state === 'ready' ? decisions.value : null;
  const decision =
    value && latest
      ? latest.stale || latest.from !== value.from || latest.to !== value.to
        ? 'earlierDecision'
        : latest.decision === 'approved'
          ? 'approved'
          : 'changesRequested'
      : null;
  const failure = (key: 'briefFailed' | 'checksFailed' | 'decisionsFailed', retry: () => void) => (
    <div role="alert" className="text-caption">
      {t(key)}{' '}
      <Button variant="tertiary" onClick={retry}>
        {pr('retry')}
      </Button>
    </div>
  );
  return (
    <>
      <Button
        variant="ghost"
        data-details-brief=""
        aria-label={t('brief')}
        className="h-auto w-full justify-start py-1 text-left"
        aria-disabled={action.state === 'checking'}
        onClick={action.open}
      >
        <span className="flex min-w-0 flex-col gap-1 whitespace-normal text-caption">
          {essential || !enabled ? (
            <span className="inline-flex items-center gap-1">
              <ScanEye aria-hidden />
              {t('brief')}
            </span>
          ) : null}
          {enabled && summary.state === 'loading' ? t('loading') : null}
          {value ? (
            <span className="flex flex-wrap items-center gap-1">
              {value.source.kind === 'unavailable' ? (
                t('unobserved')
              ) : (
                <Provenance provenance={value.source} />
              )}
              {value.verdict ? <span>{t(value.verdict)}</span> : null}
            </span>
          ) : null}
          {decision ? <span>{t(decision)}</span> : null}
          {enabled && decisions.state === 'loading' ? <span>{t('decisionsLoading')}</span> : null}
          {enabled && waiting ? <span>{t('waiting')}</span> : null}
          {enabled && activity.state === 'loading' ? <span>{t('checksLoading')}</span> : null}
          {running ? (
            <span className="tabular-nums">
              {rows
                ? t('checks', {
                    passed: rows.filter((row) => row.verdict === 'pass').length,
                    failed: rows.filter((row) => row.verdict === 'fail').length,
                    running: running.length,
                  })
                : t('running', { count: running.length })}
            </span>
          ) : null}
          {value ? (
            <span className="text-muted-foreground">
              {t(value.captured ? 'captured' : 'noCapture')}
            </span>
          ) : null}
        </span>
      </Button>
      {action.state === 'checking' ? (
        <div role="status" className="text-caption">
          {t('checkingPr')}
        </div>
      ) : null}
      {action.state === 'failed' ? (
        <div role="alert" className="text-caption">
          {t('linkFailed')}{' '}
          <Button variant="tertiary" onClick={action.open}>
            {t('retryBrief')}
          </Button>
        </div>
      ) : null}
      {summary.state === 'failed' ? failure('briefFailed', () => retryBrief((n) => n + 1)) : null}
      {activity.state === 'failed'
        ? failure('checksFailed', () => retryChecks((n) => n + 1))
        : null}
      {decisions.state === 'failed'
        ? failure('decisionsFailed', () => retryDecisions((n) => n + 1))
        : null}
    </>
  );
}

function Children({
  sessionId,
  limit,
  close,
}: {
  sessionId: string;
  limit: number;
  close: () => void;
}) {
  const t = useTranslations('SessionDetails');
  const presence = useTranslations('Presence');
  const list = useContext(SessionListUpdates);
  const children = list?.sessions.filter((s) => s.parentSessionId === sessionId) ?? [];
  const [all, setAll] = useState(false);
  if (!children.length) return null;
  const states = sessionPresences(children, list?.runs ?? []);
  return (
    <section className="min-w-0">
      <SectionLabel count={children.length}>{t('children')}</SectionLabel>
      {children.slice(0, all ? undefined : limit).map((child) => {
        const state = states.get(child.sessionId);
        if (!state) return null;
        const label = presence(state.labelKey);
        return (
          <Button
            key={child.sessionId}
            variant="ghost"
            className="w-full justify-start"
            onClick={close}
            render={<Link to="/sessions/$sessionId" params={{ sessionId: child.sessionId }} />}
          >
            <Tooltip content={label}>
              <span
                role="img"
                aria-label={label}
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  state.tone === 'active'
                    ? 'bg-info'
                    : state.tone === 'danger'
                      ? 'bg-destructive'
                      : state.tone === 'warning'
                        ? 'bg-warning'
                        : state.tone === 'success'
                          ? 'bg-success'
                          : 'bg-muted-foreground',
                )}
              />
            </Tooltip>
            <span className="truncate">{child.title}</span>
          </Button>
        );
      })}
      {children.length > limit ? (
        <Button variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
          {t(all ? 'less' : 'more')}
        </Button>
      ) : null}
    </section>
  );
}

export function SessionDetailsCard({
  sessionId,
  projectId,
  mode,
  folder,
  workArea,
  waiting = false,
  panelOpen,
  version,
  onOpen,
  origin,
}: DetailsProps) {
  const t = useTranslations('SessionDetails');
  const settings = useSettingsNavigation();
  const id = useId();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const fit = () => {
      const { width, height } = node.getBoundingClientRect();
      setSize((before) =>
        before.width === width && before.height === height ? before : { width, height },
      );
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const layout = resolveSessionDetailsCardLayout(
    Math.min(workArea ?? 0, size.width),
    size.height,
    panelOpen,
  );
  const inline = layout.mode === 'inline';
  const [collapsed, setCollapsed] = useState(false);
  const [popup, setPopup] = useState(false);
  if (inline && popup) setPopup(false);
  const shown = inline ? !collapsed : popup;
  const [activated, setActivated] = useState(false);
  if (shown && !activated) setActivated(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const transferring = useRef(false);
  const restore = useCallback(
    (node: HTMLElement | null) => () => {
      if (node?.contains(document.activeElement))
        queueMicrotask(() => {
          if (document.activeElement === document.body) trigger.current?.focus();
        });
    },
    [],
  );
  const attachTrigger = useCallback(
    (node: HTMLButtonElement | null) => {
      trigger.current = node;
      const detach = restore(node);
      return () => {
        trigger.current = null;
        detach();
      };
    },
    [restore],
  );
  const close = () => setPopup(false);
  const open = (target: DetailsTarget) => {
    transferring.current = true;
    close();
    onOpen(target);
  };
  const label = t('title');
  const essential = layout.density === 'essential';
  const button = (
    <Button
      ref={attachTrigger}
      variant="ghost"
      size="icon-compact"
      data-session-details-trigger=""
      className="aria-expanded:bg-active"
      aria-label={label}
      aria-expanded={shown}
      aria-controls={inline ? id : undefined}
      onClick={inline ? () => setCollapsed(!collapsed) : undefined}
    >
      <ClipboardList aria-hidden />
    </Button>
  );
  return (
    <>
      <div
        ref={measure}
        className="pointer-events-none absolute inset-x-0 top-[12px] bottom-[calc(var(--inline-composer-h,var(--composer-h))+12px)]"
      />
      <Popover
        open={!inline && popup}
        onOpenChange={(next) => {
          if (next) transferring.current = false;
          setPopup(next);
        }}
      >
        <TopbarActions>
          <Tooltip content={label}>{inline ? button : <PopoverTrigger render={button} />}</Tooltip>
        </TopbarActions>
        <SessionWork
          sessionId={sessionId}
          version={version}
          active={activated}
          shown={shown}
          copy={mode === 'copy'}
          origin={origin}
          open={open}
        >
          {(git, brief) => {
            if (!shown) return null;
            const card = (
              <Card
                size="compact"
                data-session-details={layout.density}
                className={cn(
                  'scroll-py-2 divide-y divide-border overflow-y-auto overscroll-contain rounded-xl p-2 text-body',
                  '[&>section>h2]:px-3 [&>section:first-child]:pt-0 [&>section:last-child]:pb-0',
                  inline && 'pointer-events-auto max-h-full border border-border bg-surface-3',
                  layout.density === 'full' ? '[&>section]:py-2' : '[&>section]:py-1',
                )}
              >
                <section className="min-w-0">
                  {!essential ? <SectionLabel>{t('workspace')}</SectionLabel> : null}
                  <Button
                    variant="ghost"
                    className="h-auto w-full justify-start py-1 text-left"
                    render={<Link {...settings.link('workspace', projectId, 'row:folder')} />}
                    onClick={close}
                  >
                    <Folder aria-hidden />
                    <span className="flex min-w-0 flex-col gap-1">
                      {folder ? <span className="truncate">{folder}</span> : null}
                      <span className="whitespace-normal text-caption text-muted-foreground">
                        {t(mode)}
                      </span>
                    </span>
                  </Button>
                </section>
                <section className="min-w-0">
                  {!essential && mode === 'copy' ? <SectionLabel>{t('brief')}</SectionLabel> : null}
                  <BriefSummary
                    sessionId={sessionId}
                    version={version}
                    waiting={waiting}
                    enabled={mode === 'copy'}
                    essential={essential}
                    action={brief}
                  />
                </section>
                <section className="min-w-0">
                  {!essential ? <SectionLabel>{t('git')}</SectionLabel> : null}
                  {git}
                </section>
                <Children
                  sessionId={sessionId}
                  limit={essential ? 1 : layout.density === 'compact' ? 3 : 6}
                  close={close}
                />
              </Card>
            );
            return inline ? (
              <aside
                id={id}
                ref={restore}
                aria-label={label}
                data-focus-region="conversation"
                className="pointer-events-none absolute top-[12px] z-10"
                style={{ width: layout.width, right: layout.right, height: size.height }}
              >
                {card}
              </aside>
            ) : (
              <PopoverPopup
                ref={restore}
                aria-label={label}
                align="end"
                padding="none"
                width="md"
                finalFocus={() =>
                  transferring.current || brief.state === 'checking' ? false : trigger.current
                }
              >
                {card}
              </PopoverPopup>
            );
          }}
        </SessionWork>
      </Popover>
    </>
  );
}
