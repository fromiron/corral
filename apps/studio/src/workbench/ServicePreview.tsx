import type { StartPreviewInput, UserTaskView, WorkspacePreview } from '@corral/client';
import type { PortCandidate } from '@corral/contracts';
import { Button, fontWeights, Input, Select } from '@corral/react/components';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { previewDesktop as desktop } from '../desktop.tsx';
import { useServices } from '../services.tsx';
import { usePreviewTabs } from './browser/previewTabs.tsx';
import { CandidateRows, shownCandidates, useLivePreviews } from './livePreviews.tsx';
import { PreviewFeedback } from './PreviewFeedback.tsx';
import { type PreviewOutput, PreviewView } from './PreviewView.tsx';

/** Select an owned command, never an arbitrary localhost address. */
export function ServicePreview({ sessionId, projectId }: { sessionId: string; projectId: string }) {
  const t = useTranslations('Preview');
  const portId = useId();
  const { workspaces, workspaceId, mode } = useServices();
  // Where the desktop's browser tab is, the preview opens in a preview tab and stops when that
  // tab closes or the conversation is left (features/browser-tab.md 닫기와 떠나기), never when
  // this pane goes. Elsewhere it opens in the separate preview window and goes with this pane.
  const tabs = usePreviewTabs();
  const inTabs = useRef(Boolean(tabs));
  inTabs.current = Boolean(tabs);
  const context = useMemo(
    () => ({ workspaces, workspaceId, sessionId, projectId }),
    [workspaces, workspaceId, sessionId, projectId],
  );
  const current = useRef(context);
  current.current = context;
  const [commands, setCommands] = useState<
    { id: string; label: string; kind: PreviewOutput['kind'] }[]
  >([]);
  const [operationId, select] = useState('');
  const [typedPort, setPort] = useState<string | null>(null);
  const [opened, setOpened] = useState<{
    context: typeof context;
    lease: WorkspacePreview;
    output: PreviewOutput | null;
  } | null>(null);
  const lease = opened?.context === context ? opened.lease : null;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const reread = useRef(() => {});
  const alive = useRef(true);
  const shared = useLivePreviews();
  const candidates =
    (tabs || desktop) && shared?.sessionId === sessionId ? shownCandidates(shared) : [];
  const port = typedPort ?? String(candidates.length === 1 ? candidates[0]?.port : 5173);
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new destination must not inherit the previous pending state.
  useEffect(() => {
    setPending(false);
    setError(null);
  }, [context]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!workspaces || mode !== 'server') return;
    let live = true;
    // A Run's command or a task a person started; a terminal's server is not owned.
    const refresh = () =>
      void Promise.all([
        workspaces.commands(sessionId),
        workspaces.tasks
          ? workspaces.tasks(sessionId).then((value) => value.tasks)
          : Promise.resolve([] as UserTaskView[]),
      ]).then(
        ([items, tasks]) => {
          if (!live) return;
          setUnread(null);
          setCommands([
            ...tasks
              .filter((task) => task.state === 'running')
              .map((task) => ({
                id: task.operationId,
                kind: 'task' as const,
                label: `${task.packageManager} run ${task.script}`,
              })),
            ...items
              .filter((item) => item.state === 'running')
              .map((item) => ({
                id: item.id,
                kind: 'command' as const,
                label: `${item.command ?? item.shellId} · ${item.cwd}`,
              })),
          ]);
        },
        (failure) => {
          if (live) setUnread(failure instanceof Error ? failure.message : String(failure));
        },
      );
    reread.current = refresh;
    refresh();
    const interval = setInterval(refresh, 3000);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [sessionId, workspaces, mode]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Leaving the host or session closes its owned preview.
  useEffect(
    () => () => {
      if (opened && !inTabs.current)
        void opened.context.workspaces
          ?.stopPreview(opened.context.sessionId, opened.lease.leaseId)
          .catch(() => {});
    },
    [opened, context],
  );
  if (mode !== 'server') return null;
  // The Preview tab is this pane's own view, so an idle one says why it is empty.
  if (!commands.length && !candidates.length)
    return (
      <>
        {unread === null ? (
          <p className="text-caption text-muted-foreground">{t('noService')}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" className="m-0 text-caption text-destructive">
              {t('servicesUnread', { message: unread })}
            </p>
            <Button variant="tertiary" onClick={() => reread.current()}>
              {t('retry')}
            </Button>
          </div>
        )}
      </>
    );
  const selected = commands.find((item) => item.id === operationId)?.id ?? commands[0]?.id ?? '';
  const start = async (input: StartPreviewInput, chosen: (typeof commands)[number] | undefined) => {
    if (!workspaces || !(tabs || desktop)) return;
    setPending(true);
    setError(null);
    let next: WorkspacePreview | undefined;
    try {
      next = await workspaces.startPreview(sessionId, input);
      if (!alive.current || current.current !== context) {
        await workspaces.stopPreview(sessionId, next.leaseId);
        return;
      }
      if (tabs) {
        if (!tabs.open(next.leaseId, { started: true })) {
          await workspaces.stopPreview(sessionId, next.leaseId);
          return;
        }
      } else await desktop?.openPreview(sessionId, next.leaseId);
      if (alive.current && current.current === context)
        setOpened({
          context,
          lease: next,
          output: chosen ? { kind: chosen.kind, operationId: chosen.id } : null,
        });
      else await workspaces.stopPreview(sessionId, next.leaseId);
    } catch (reason) {
      if (next) await workspaces.stopPreview(sessionId, next.leaseId).catch(() => {});
      if (alive.current && current.current === context)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (alive.current && current.current === context) setPending(false);
    }
  };
  const openCandidate = (candidate: PortCandidate) => {
    const owner = commands.find((item) => item.id === candidate.ownerId);
    setPort(String(candidate.port));
    if (owner) select(owner.id);
    void start(
      {
        candidateId: candidate.id,
        ownerKind: candidate.ownerKind,
        copyGeneration: candidate.copyGeneration,
      },
      owner,
    );
  };
  return (
    <section aria-label={t('service')} className="flex flex-col gap-2 border-b border-border pb-2">
      <h3 className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('service')}
      </h3>
      {commands.length ? (
        <>
          <Select
            label={t('operation')}
            value={selected}
            onValueChange={select}
            disabled={pending}
            options={commands.map((item) => ({ value: item.id, label: item.label }))}
          />
          <label htmlFor={portId} className="flex items-center gap-2 text-caption">
            {t('port')}
            <Input
              id={portId}
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={pending}
              onChange={(event) => setPort(event.target.value)}
            />
          </label>
        </>
      ) : null}
      <CandidateRows candidates={candidates} onOpen={openCandidate} disabled={pending} />
      {!commands.length ? null : tabs || desktop ? (
        <Button
          variant="tertiary"
          disabled={
            pending ||
            !selected ||
            !Number.isInteger(Number(port)) ||
            Number(port) < 1024 ||
            Number(port) > 65535
          }
          onClick={() =>
            void start(
              { operationId: selected, port: Number(port) },
              commands.find((item) => item.id === selected),
            )
          }
        >
          {t('openInteractive')}
        </Button>
      ) : (
        <p className="text-caption text-muted-foreground">{t('desktopOnly')}</p>
      )}
      {lease ? (
        <Button
          variant="ghost"
          onClick={async () => {
            try {
              await workspaces?.stopPreview(sessionId, lease.leaseId);
              if (current.current === context) setOpened(null);
            } catch (reason) {
              setError(reason instanceof Error ? reason.message : String(reason));
            }
          }}
        >
          {t('close')}
        </Button>
      ) : null}
      {lease && opened ? (
        <PreviewView sessionId={sessionId} lease={lease} output={opened.output} />
      ) : null}
      {/* Element capture is the separate preview window's; a preview tab has none. */}
      {lease && !tabs ? (
        <PreviewFeedback
          key={`${workspaceId}:${sessionId}:${lease.leaseId}`}
          projectId={projectId}
          sessionId={sessionId}
          lease={lease}
        />
      ) : null}
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
