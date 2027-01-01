import {
  Button,
  Card,
  cn,
  Popover,
  PopoverPopup,
  Provenance,
  SectionLabel,
  Tooltip,
} from '@corral/react/components';
import { Folder, ScanEye } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useCallback, useContext, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../../commandRegistry.ts';
import { type StudioServices, useServices } from '../../services.tsx';
import { useBriefReading } from '../briefReading.ts';
import { checkStanding, useStandingLabel } from '../briefStanding.ts';
import { useSettingsNavigation } from '../navigation.ts';
import { sessionPresences } from '../sessionList.ts';
import { SessionListUpdates } from '../useConversationSignals.ts';
import { briefVisualBlock } from '../visualPairs.ts';
import {
  readSessionReviewAgain,
  useChecksVersion,
  useWorkspaceVersion,
} from '../workspaceEvents.ts';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { resolveSessionDetailsCardLayout } from './sessionDetailsCardLayout.ts';
import {
  type BriefAction,
  BriefFeedback,
  type DetailsTarget,
  type SessionLinks,
  SessionWork,
} from './WorkEntry.tsx';

export const DETAILS_COMMAND = 'session:details';
const titleMenu = () => document.querySelector<HTMLElement>('[data-title-menu]');

type DetailsProps = {
  sessionId: string;
  projectId: string;
  version: string;
  folder: string | undefined;
  mode: 'copy' | 'direct' | 'none' | 'loading' | 'failed';
  links: SessionLinks;
  waiting?: boolean;
  workArea: number | null;
  panelOpen: boolean;
  onOpen: (target: DetailsTarget) => void;
};

function checkActivity(workspaces: StudioServices['workspaces'], sessionId: string) {
  let pending: string[] = [];
  return async () => {
    if (!workspaces?.verifications) return null;
    const records = await workspaces.verifications(sessionId);
    const running = records.filter((r) => r.state === 'running' && !r.stale && !r.configChanged);
    if (pending.some((id) => !running.some((r) => r.verificationId === id)))
      readSessionReviewAgain(workspaces, sessionId);
    pending = running.map((r) => r.verificationId);
    return running.map((r) => r.commandId);
  };
}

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
  const { workspaces, workspaceId } = useServices();
  const checks = useChecksVersion();
  const workspace = useWorkspaceVersion();
  const source = useMemo(
    () => ({
      revision: JSON.stringify([workspace, checks, version]),
      read: checkActivity(enabled ? workspaces : null, sessionId),
    }),
    [workspace, checks, version, enabled, workspaces, sessionId],
  );
  const [checksAttempt, retryChecks] = useState(0);
  const [briefAttempt, retryBrief] = useState(0);
  const [decisionAttempt, retryDecisions] = useState(0);
  const activity = useWorkspaceReading(
    ['details-checks', workspaceId ?? '', sessionId, String(enabled)],
    `${source.revision}:${checksAttempt}`,
    source.read,
    (running) => !!running?.length,
  );
  const { read: summary } = useBriefReading(
    sessionId,
    version,
    enabled && !!workspaces?.proofBrief,
    briefAttempt,
    { running: !!activity.value?.length },
  );
  const decisions = useWorkspaceReading(
    ['details-decisions', workspaceId ?? '', sessionId, String(enabled)],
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
  const rows = value?.checksCompare.rows.filter((row) => !running?.includes(row.commandId));
  const standing = useStandingLabel(value ? checkStanding(value) : null);
  const latest = decisions.state === 'ready' ? decisions.value : null;
  const decision =
    value && latest
      ? latest.stale || latest.from !== value.baseTree || latest.to !== value.headTree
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
        size="row"
        variant="ghost"
        data-details-brief=""
        aria-label={t('brief')}
        className="w-full"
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
              {!running?.length ? <span>{standing}</span> : null}
              {value.overallProvenance.kind === 'unavailable' ? (
                t('unobserved')
              ) : (
                <Provenance provenance={value.overallProvenance} />
              )}
              {value.latestVerdict ? <span>{t(value.latestVerdict)}</span> : null}
            </span>
          ) : null}
          {decision ? <span>{t(decision)}</span> : null}
          {enabled && decisions.state === 'loading' ? <span>{t('decisionsLoading')}</span> : null}
          {enabled && waiting ? <span>{t('waiting')}</span> : null}
          {enabled && activity.state === 'loading' ? <span>{t('checksLoading')}</span> : null}
          {running?.length ? (
            <span className="tabular-nums">
              {rows
                ? t('checks', {
                    passed: rows.filter(
                      (row) => row.head.provenance.kind !== 'stale' && row.head.verdict === 'pass',
                    ).length,
                    failed: rows.filter(
                      (row) => row.head.provenance.kind !== 'stale' && row.head.verdict === 'fail',
                    ).length,
                    running: running.length,
                  })
                : t('running', { count: running.length })}
            </span>
          ) : null}
          {value ? (
            <span className="text-muted-foreground">
              {t(briefVisualBlock(value).pairs.length ? 'captured' : 'noCapture')}
            </span>
          ) : null}
        </span>
      </Button>
      <BriefFeedback action={action} />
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
  links,
}: DetailsProps) {
  const t = useTranslations('SessionDetails');
  const commands = useTranslations('Commands');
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
  const transferring = useRef(false);
  const restore = useCallback(
    (node: HTMLElement | null) => () => {
      if (node?.contains(document.activeElement))
        queueMicrotask(() => {
          if (document.activeElement === document.body) titleMenu()?.focus();
        });
    },
    [],
  );
  const close = () => setPopup(false);
  const open = (target: DetailsTarget) => {
    transferring.current = true;
    close();
    onOpen(target);
  };
  const label = t('title');
  const essential = layout.density === 'essential';
  useRegisterCommands('session-details', [
    {
      id: DETAILS_COMMAND,
      title: label,
      group: commands('groups.session'),
      run: () => {
        transferring.current = false;
        if (inline) setCollapsed(!collapsed);
        else setPopup(!popup);
      },
    },
  ]);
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
        <SessionWork
          sessionId={sessionId}
          version={version}
          active={activated}
          shown={shown}
          copy={mode === 'copy'}
          links={links}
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
                    size="row"
                    variant="ghost"
                    className="w-full"
                    render={<Link {...settings.link('project', projectId, 'row:folder')} />}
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
                anchor={titleMenu}
                align="start"
                padding="none"
                width="md"
                finalFocus={() =>
                  transferring.current || brief.state === 'checking' ? false : titleMenu()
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
