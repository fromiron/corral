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
import { readWorkspaceAgain, useChecksVersion } from '../workspaceEvents.ts';
import { useWorkspaceReading } from '../workspaceReading.ts';
import { resolveSessionDetailsCardLayout } from './sessionDetailsCardLayout.ts';
import { type DetailsTarget, SessionWork } from './WorkEntry.tsx';

type DetailsProps = {
  sessionId: string;
  projectId: string;
  version: string;
  folder: string | undefined;
  mode: 'copy' | 'direct' | 'none' | 'loading' | 'failed';
  origin?: ReviewPrOrigin | null | undefined;
  workArea: number | null;
  panelOpen: boolean;
  onOpen: (target: DetailsTarget) => void;
};

function BriefSummary({
  sessionId,
  version,
  enabled,
  essential,
  open,
}: Pick<DetailsProps, 'sessionId' | 'version'> & {
  enabled: boolean;
  essential: boolean;
  open: () => void;
}) {
  const t = useTranslations('SessionDetails');
  const pr = useTranslations('PullRequests');
  const { workspaces } = useServices();
  const locale = useLocale() === 'ko' ? 'ko' : 'en';
  const checks = useChecksVersion();
  const read = useWorkspaceReading(
    ['details-brief', sessionId, locale, String(enabled)],
    JSON.stringify([checks, version]),
    async () => {
      if (!enabled || !workspaces?.proofBrief) return null;
      const [brief, records] = await Promise.all([
        workspaces.proofBrief(sessionId, locale),
        workspaces.verifications?.(sessionId) ?? [],
      ]);
      const running = records.filter((r) => r.state === 'running' && !r.stale && !r.configChanged);
      const rows = brief.checksCompare.rows.filter(
        (row) => !running.some((r) => r.commandId === row.commandId),
      );
      return {
        source: brief.overallProvenance,
        verdict: brief.latestVerdict,
        passed: rows.filter((row) => row.head.verdict === 'pass').length,
        failed: rows.filter((row) => row.head.verdict === 'fail').length,
        running: running.length,
        captured: brief.visualCompare.pairs.length > 0,
      };
    },
    (value) => !!value?.running,
  );
  const value = read.state === 'failed' ? null : read.value;
  return (
    <>
      <Button
        variant="ghost"
        data-details-brief=""
        aria-label={t('brief')}
        className="h-auto w-full justify-start py-1 text-left"
        onClick={open}
      >
        <span className="flex min-w-0 flex-col gap-1 whitespace-normal text-caption">
          {essential || !enabled ? (
            <span className="inline-flex items-center gap-1">
              <ScanEye aria-hidden />
              {t('brief')}
            </span>
          ) : null}
          {!value && enabled ? (read.state === 'loading' ? t('loading') : t('unobserved')) : null}
          {value ? (
            <>
              <span className="flex flex-wrap items-center gap-1">
                {value.source.kind === 'unavailable' ? (
                  t('unobserved')
                ) : (
                  <Provenance provenance={value.source} />
                )}
                {value.verdict ? t(value.verdict) : null}
              </span>
              <span className="tabular-nums">
                {t('checks', {
                  passed: value.passed,
                  failed: value.failed,
                  running: value.running,
                })}
              </span>
              <span className="text-muted-foreground">
                {t(value.captured ? 'captured' : 'noCapture')}
              </span>
            </>
          ) : null}
        </span>
      </Button>
      {read.state === 'failed' && read.error?.code !== 'TARGET_NOT_FOUND' ? (
        <div role="alert" className="text-caption">
          {t('briefFailed')}{' '}
          <Button variant="tertiary" onClick={readWorkspaceAgain}>
            {pr('retry')}
          </Button>
        </div>
      ) : null}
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
          copy={mode === 'copy'}
          origin={origin}
          open={open}
        >
          {(git, linked) => {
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
                    className="w-full justify-start"
                    render={<Link {...settings.link('workspace', projectId, 'row:folder')} />}
                    onClick={close}
                  >
                    <Folder aria-hidden />
                    {folder ? <span className="truncate">{folder}</span> : null}
                    <span className="shrink-0 text-caption text-muted-foreground">{t(mode)}</span>
                  </Button>
                </section>
                <section className="min-w-0">
                  {!essential && mode === 'copy' ? <SectionLabel>{t('brief')}</SectionLabel> : null}
                  <BriefSummary
                    sessionId={sessionId}
                    version={version}
                    enabled={mode === 'copy'}
                    essential={essential}
                    open={() =>
                      open(
                        linked ? { ...linked, prView: 'brief' } : { panel: 'changes', brief: true },
                      )
                    }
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
                finalFocus={() => (transferring.current ? false : trigger.current)}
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
