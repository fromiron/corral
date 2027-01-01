import { ApiError } from '@corral/client';
import {
  type ProofCaptureCandidate,
  ProofCaptureOnceRequest,
  type ProofCaptureOptions,
  type VisualCompareBlock,
} from '@corral/contracts';
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Input,
  Select,
} from '@corral/react/components';
import { Camera } from '@corral/react/icons';
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../../../services.tsx';
import {
  captureInstallCommands,
  missingNpm,
  useCaptureText,
} from '../../../workbench/autoCaptureMessages.ts';
import { useModalConfirmation } from '../../../workbench/modalConfirmation.ts';
import {
  type CaptureFields,
  captureIssue,
  captureOption,
  VisualScenarioFields,
} from '../../../workbench/VisualScenarioFields.tsx';
import { currentVisualPair } from '../../../workbench/visualPairs.ts';
import { readWorkspaceAgain } from '../../../workbench/workspaceEvents.ts';
import { VisualCompare } from './VisualCompare.tsx';

const packageFiles = {
  manager: 'pnpm',
  manifest: 'package.json',
  lockfile: 'pnpm-lock.yaml',
  npmLockfile: 'package-lock.json',
  npmShrinkwrap: 'npm-shrinkwrap.json',
};

type SetupProps = {
  sessionId: string;
  baseTree: string;
  headTree: string;
  reload: () => void;
  onDiscover?: () => void;
  hasCaptures?: boolean;
  enabled?: boolean;
  settingsAction?: ReactNode;
};
type Workspaces = NonNullable<StudioServices['workspaces']>;
type Draft = {
  options: ProofCaptureOptions;
  candidate: ProofCaptureCandidate;
  edits: Partial<CaptureFields>;
  saveAs: string | null;
};
type Panel =
  | { state: 'reading' }
  | { state: 'notice'; message: string; empty?: boolean; previous?: Draft | undefined }
  | {
      state: 'draft';
      draft: Draft;
      busy?: boolean;
      error?: string;
      retry?: ProofCaptureOnceRequest;
    }
  | { state: 'captured'; block: VisualCompareBlock; name?: string | undefined };

function captureFields({ candidate, edits }: Draft): CaptureFields {
  const { route, readiness, viewports, themes } = candidate;
  return { route, readiness, viewports, themes, ...edits };
}

function canSaveScenario(options: ProofCaptureOptions, candidate: ProofCaptureCandidate) {
  return options.canSave && candidate.source !== 'static';
}

function suggestion(
  options: ProofCaptureOptions,
  candidate: ProofCaptureCandidate,
  previous?: Draft,
): Panel {
  return {
    state: 'draft',
    draft: {
      options,
      candidate,
      edits: previous?.edits ?? {},
      saveAs: canSaveScenario(options, candidate) ? (previous?.saveAs ?? null) : null,
    },
  };
}

function failure(cause: unknown, reading: boolean) {
  if (cause instanceof ApiError) {
    if (cause.code === 'REVISION_CONFLICT') return 'stale';
    if (cause.code === 'REPOSITORY_TRUST_REQUIRED') return 'trustRequired';
    if (
      cause.code === 'CAPABILITY_DENIED' ||
      cause.code === 'TARGET_TERMINAL' ||
      cause.code === 'TARGET_NOT_FOUND' ||
      cause.code === 'WORKTREE_REQUIRED' ||
      cause.code === 'SHARED_CONFIG_READ_ONLY'
    )
      return 'denied';
    if (cause.code === 'SCHEMA_INVALID') return 'invalidCapture';
  }
  return reading ? 'readFailed' : 'unconfirmed';
}

const focusResult = (title: HTMLHeadingElement | null) => title?.focus({ preventScroll: true });

export function CaptureSetup(props: SetupProps) {
  const { mode, workspaces, workspaceId } = useServices();
  if (mode !== 'server' || !workspaces?.proofCaptureOptions || !workspaces.captureProofBriefOnce)
    return null;
  return (
    <CaptureEntry
      key={JSON.stringify([workspaceId, props.sessionId, props.baseTree, props.headTree])}
      {...props}
      workspaces={workspaces}
    />
  );
}

function CaptureEntry({
  sessionId,
  baseTree,
  headTree,
  workspaces,
  reload,
  onDiscover,
  hasCaptures,
  enabled = true,
  settingsAction,
}: SetupProps & { workspaces: Workspaces }) {
  const t = useTranslations('BriefCapture');
  const capture = useCaptureText();
  const missing = useTranslations('ProofBrief.unavailable');
  const trustId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const release = useCallback(() => () => request.current?.abort(), []);
  const [panel, setPanel] = useState<Panel | null>(null);
  const busy = panel?.state === 'draft' && Boolean(panel.busy);
  const direct = panel?.state === 'draft' && panel.draft.candidate.source === 'static';
  useModalConfirmation(Boolean(panel));

  function close() {
    request.current?.abort();
    request.current = null;
    setPanel(null);
    if (panel?.state === 'draft' && panel.retry) reconcile(Boolean(panel.retry.saveAs));
  }

  async function discover() {
    if (request.current || !enabled) return;
    onDiscover?.();
    const previous = panel?.state === 'notice' ? panel.previous : undefined;
    const controller = new AbortController();
    request.current = controller;
    setPanel({ state: 'reading' });
    try {
      const options = await workspaces.proofCaptureOptions(sessionId, controller.signal);
      if (controller.signal.aborted) return;
      const candidate = options.candidates[0];
      if (options.baseTree !== baseTree || options.headTree !== headTree) {
        setPanel({ state: 'notice', message: t('stale') });
        reload();
      } else if (!candidate) {
        setPanel({ state: 'notice', message: t('noCandidates'), empty: true });
      } else {
        const same =
          previous && options.copyGeneration === previous.options.copyGeneration
            ? options.candidates.find(
                (item) =>
                  item.id === previous.candidate.id &&
                  item.source === previous.candidate.source &&
                  item.command === previous.candidate.command &&
                  item.cwd === previous.candidate.cwd &&
                  item.preparation === previous.candidate.preparation &&
                  item.route === previous.candidate.route &&
                  (!previous.edits.viewports ||
                    JSON.stringify(item.viewports) ===
                      JSON.stringify(previous.candidate.viewports)),
              )
            : undefined;
        setPanel(same ? suggestion(options, same, previous) : suggestion(options, candidate));
      }
    } catch (cause) {
      if (!controller.signal.aborted)
        setPanel({ state: 'notice', message: t(failure(cause, true)), previous });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  function reconcile(saved: boolean) {
    if (saved) readWorkspaceAgain();
    reload();
  }

  async function launch(draft: Draft, retry?: ProofCaptureOnceRequest) {
    if (request.current || !enabled) return;
    const { options, candidate, saveAs } = draft;
    const parsed = ProofCaptureOnceRequest.safeParse(
      retry ?? {
        operationId: `capture_${crypto.randomUUID()}`,
        candidateId: candidate.id,
        fingerprint: options.fingerprint,
        ...captureFields(draft),
        ...(canSaveScenario(options, candidate) && saveAs !== null ? { saveAs } : {}),
      },
    );
    if (!parsed.success) {
      setPanel({ state: 'draft', draft, error: t(captureIssue(parsed.error.issues[0]?.path[0])) });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPanel({ state: 'draft', draft, busy: true });
    try {
      const block = await workspaces.captureProofBriefOnce(
        sessionId,
        parsed.data,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const source = block.provenance;
      if (source.kind === 'unavailable' && source.reason === 'cleanup_unconfirmed') {
        setPanel({ state: 'notice', message: t('cleanup') });
        return;
      }
      if (source.kind === 'unavailable' && source.reason !== 'source_drift') {
        const error =
          candidate.source !== 'static' && missingNpm(source)
            ? capture('npmRefused.runtime_unavailable')
            : source.reason === 'not_run'
              ? missing('notRun.visual')
              : source.reason === 'readiness_failed' && parsed.data.component
                ? t('componentNotReady', { state: parsed.data.component.state })
                : `${missing(`reason.${source.reason}`)} ${missing(`next.${source.reason}`)}`;
        setPanel({ state: 'draft', draft, error });
        return;
      }
      if (
        source.kind !== 'observed' ||
        source.tree !== headTree ||
        !block.pairs.length ||
        block.private ||
        block.pairs.some((pair) => pair.private || !currentVisualPair(pair, baseTree, headTree))
      ) {
        setPanel({ state: 'notice', message: t('stale') });
      } else {
        setPanel({ state: 'captured', block, name: parsed.data.saveAs });
      }
      reconcile(Boolean(parsed.data.saveAs));
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (
        candidate.source !== 'static' &&
        cause instanceof ApiError &&
        cause.code === 'CAPABILITY_DENIED' &&
        missingNpm(cause)
      ) {
        setPanel({
          state: 'notice',
          message: capture('npmRefused.runtime_unavailable'),
          previous: draft,
        });
        return;
      }
      if (
        candidate.source !== 'static' &&
        candidate.preparation &&
        cause instanceof ApiError &&
        cause.code === 'CAPABILITY_DENIED' &&
        (cause.reason === 'runtime_unavailable' ||
          cause.reason === 'preparation_inputs_unsupported')
      ) {
        setPanel({
          state: 'notice',
          message:
            candidate.preparation === 'npm_ci'
              ? capture(`npmRefused.${cause.reason}`)
              : t(`preparationRefused.${cause.reason}`, packageFiles),
          previous: draft,
        });
        return;
      }
      const message = failure(cause, false);
      if (message === 'unconfirmed') {
        setPanel({ state: 'draft', draft, error: t('retryHint'), retry: parsed.data });
      } else if (message === 'invalidCapture')
        setPanel({ state: 'draft', draft, error: t(message) });
      else {
        setPanel({
          state: 'notice',
          message: t(message),
          previous: message === 'stale' ? draft : undefined,
        });
        if (message === 'stale') reconcile(Boolean(parsed.data.saveAs));
        if (message === 'denied') reload();
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div ref={release} className="flex min-w-0 items-center">
      <Button
        ref={trigger}
        variant="tertiary"
        aria-haspopup="dialog"
        disabled={!enabled}
        onClick={() => void discover()}
      >
        <Camera aria-hidden />
        {t(hasCaptures ? 'newCapture' : 'open')}
      </Button>
      {panel ? (
        <Dialog
          open
          onOpenChange={(open, event) => {
            if (open) return;
            if (busy || (event.event instanceof KeyboardEvent && event.event.isComposing))
              event.cancel();
            else close();
          }}
        >
          <DialogContent
            size={panel.state === 'captured' ? 'xl' : 'lg'}
            showCloseButton={!busy}
            finalFocus={trigger}
            className="overflow-hidden max-sm:w-[calc(100%-0.5rem)] max-sm:px-3 max-sm:py-4"
          >
            <div className="grid max-h-[calc(100dvh-5rem)] min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] text-body">
              <DialogHeader className="pr-5">
                <DialogTitle
                  ref={panel.state === 'captured' ? focusResult : undefined}
                  tabIndex={-1}
                >
                  {t(panel.state === 'captured' ? 'comparisonReady' : 'title')}
                </DialogTitle>
                {panel.state === 'draft' ? (
                  <DialogDescription>
                    {direct ? capture('staticFiles') : t('description')}
                  </DialogDescription>
                ) : null}
              </DialogHeader>
              <DialogPanel
                scrollFade={false}
                className={cn('flex min-w-0 flex-col gap-3', panel.state !== 'captured' && 'pe-4')}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                  if (event.target instanceof Element && event.target.closest('a[href]')) close();
                }}
              >
                {panel.state === 'reading' ? <p role="status">{t('reading')}</p> : null}
                {panel.state === 'notice' ? (
                  <>
                    <div role={panel.empty ? 'status' : 'alert'} className="flex flex-col gap-2">
                      <p className="m-0">{panel.message}</p>
                      {panel.empty ? (
                        <details className="text-caption">
                          <summary className="cursor-pointer py-1">
                            {t('packageSetup', packageFiles)}
                          </summary>
                          <p className="m-0 text-muted-foreground">
                            {t('packageConditions', packageFiles)}
                          </p>
                        </details>
                      ) : null}
                    </div>
                    {settingsAction ? <div>{settingsAction}</div> : null}
                  </>
                ) : null}
                {panel.state === 'draft' ? (
                  <CaptureDraft
                    draft={panel.draft}
                    disabled={!enabled || busy || Boolean(panel.retry)}
                    update={setPanel}
                  />
                ) : null}
                {panel.state === 'captured' ? (
                  <>
                    {panel.name ? (
                      <p role="status" className="wrap-anywhere">
                        {t('saved', { name: panel.name })}
                      </p>
                    ) : null}
                    <VisualCompare
                      framed={false}
                      block={panel.block}
                      imageUrl={(captureId) =>
                        workspaces.proofCaptureImageUrl(sessionId, captureId)
                      }
                    />
                  </>
                ) : null}
              </DialogPanel>
              <div className="border-t border-border-subtle">
                {panel.state === 'draft' && panel.error ? (
                  <p role="alert" className="mt-3 text-caption text-destructive">
                    {panel.error}
                  </p>
                ) : null}
                {busy ? (
                  <p role="status" className="mt-3 text-caption">
                    {t('busy')}
                  </p>
                ) : null}
                {panel.state === 'draft' && !busy ? (
                  <p id={trustId} className="mt-3 text-caption text-muted-foreground">
                    {direct ? capture('staticTrust') : t('trust')}
                  </p>
                ) : null}
                <DialogFooter className="mt-3 flex-wrap">
                  {busy && panel.state === 'draft' ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        request.current?.abort();
                        request.current = null;
                        setPanel({ state: 'notice', message: t('stopped') });
                        reconcile(panel.draft.saveAs !== null);
                      }}
                    >
                      {t('stop')}
                    </Button>
                  ) : (
                    <Button
                      variant={panel.state === 'captured' ? 'primary' : 'tertiary'}
                      onClick={close}
                    >
                      {t(panel.state === 'captured' ? 'done' : 'cancel')}
                    </Button>
                  )}
                  {panel.state === 'notice' ? (
                    <Button disabled={!enabled} onClick={() => void discover()}>
                      {t('refresh')}
                    </Button>
                  ) : null}
                  {panel.state === 'draft' ? (
                    <Button
                      aria-describedby={busy ? undefined : trustId}
                      disabled={
                        !enabled ||
                        busy ||
                        (panel.draft.saveAs !== null && !panel.draft.saveAs.trim())
                      }
                      loading={busy}
                      onClick={() => void launch(panel.draft, panel.retry)}
                    >
                      {panel.retry
                        ? t('retryCapture')
                        : direct
                          ? t('open')
                          : t(panel.draft.saveAs === null ? 'launch' : 'launchSave')}
                    </Button>
                  ) : null}
                </DialogFooter>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function CaptureDraft({
  draft,
  disabled,
  update,
}: {
  draft: Draft;
  disabled: boolean;
  update: (panel: Panel) => void;
}) {
  const t = useTranslations('BriefCapture');
  const capture = useCaptureText();
  const { options, candidate, edits, saveAs } = draft;
  const direct = candidate.source === 'static';
  const canSave = canSaveScenario(options, candidate);
  const suggested = edits.route === undefined || edits.route === candidate.route;
  const previewName = (item: ProofCaptureCandidate) =>
    item.source === 'static'
      ? capture('staticMethod')
      : (item.framework ?? t(item.source === 'registered' ? 'registered' : 'detected'));
  const patch = (changes: Partial<Draft>) =>
    update({ state: 'draft', draft: { ...draft, ...changes } });
  return (
    <fieldset disabled={disabled} className="@container/capture flex min-w-0 flex-col gap-2">
      {options.candidates.length > 1 ? (
        <Select
          label={
            options.candidates.some((item) => item.source === 'static')
              ? capture('method')
              : t('candidate')
          }
          value={candidate.id}
          disabled={disabled}
          options={options.candidates.map((item) => ({
            value: item.id,
            label: `${previewName(item)} · ${item.route}`,
            hint: (
              <code className="whitespace-pre-wrap wrap-anywhere">
                {item.cwd && item.cwd !== '.' ? `${item.cwd} · ` : ''}
                {item.source === 'static' ? capture('noInstall') : item.command}
              </code>
            ),
          }))}
          onValueChange={(id) => {
            const next = options.candidates.find((item) => item.id === id);
            if (next) update(suggestion(options, next));
          }}
        />
      ) : null}
      <div className="flex min-w-0 flex-col gap-1 rounded-lg bg-muted p-3 text-caption wrap-anywhere">
        {direct ? (
          <span>
            {capture('staticMethod')} · {capture('noInstall')}
          </span>
        ) : (
          <>
            <span className="text-muted-foreground">
              {[
                candidate.framework,
                t(candidate.source === 'registered' ? 'registered' : 'detected'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {candidate.preparation ? (
              <code>{captureInstallCommands[candidate.preparation]}</code>
            ) : null}
            <code className="whitespace-pre-wrap">{candidate.command}</code>
            {candidate.cwd && candidate.cwd !== '.' ? (
              <span>{t('location', { path: candidate.cwd })}</span>
            ) : null}
            <span>
              {candidate.port ? t('port', { port: String(candidate.port) }) : t('autoPort')}
            </span>
            {candidate.source === 'registered' ? <span>{t('registeredHint')}</span> : null}
          </>
        )}
        {suggested && candidate.routeSource ? (
          <span className="text-muted-foreground">
            {capture(`source.${candidate.routeSource}`)}
          </span>
        ) : null}
      </div>
      <VisualScenarioFields
        key={candidate.id}
        value={captureFields(draft)}
        initialViewports={candidate.viewports}
        relatedPath={suggested ? candidate.relatedPath : undefined}
        disabled={disabled}
        onChange={(changes) => patch({ edits: { ...edits, ...changes } })}
        extraOption={
          canSave ? (
            <Checkbox
              className={captureOption}
              label={t('save')}
              checked={saveAs !== null}
              disabled={disabled}
              onToggle={() => patch({ saveAs: saveAs === null ? '' : null })}
            />
          ) : null
        }
      />
      {canSave && saveAs !== null ? (
        <label className="flex min-w-0 flex-col gap-1">
          {t('name')}
          <Input
            name="saveAs"
            maxLength={120}
            value={saveAs}
            onChange={(event) => patch({ saveAs: event.target.value })}
          />
        </label>
      ) : null}
    </fieldset>
  );
}
