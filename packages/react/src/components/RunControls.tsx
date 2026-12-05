import type { CorralDefinition, PermissionMode, RoleRunOverrides } from '@corral/contracts';
import { type HarnessOverrides, type StartFrom, TERMINAL_RUN_STATUSES } from '@corral/contracts';
import { type ReactNode, type Ref, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useStudioStores } from '../context.tsx';
import { compileDraft, type DraftCompilation } from '../editor/model.ts';
import type { SavedRevision } from '../run/session.ts';
import { Button, Select } from './index.ts';

/**
 * Starts a runnable draft. A host that saves first returns the committed draft (demo) or
 * a pinned revision (server); null means saving failed and nothing starts.
 */
export function RunControls({
  startMock,
  permissionMode,
  permissionPicker,
  onOpen,
  modelConnections,
  onStarted,
  beforeStart,
  validation,
  onShowProblems,
  onOpenConversation,
  liveAvailable = false,
  startFrom = null,
  onClearStartFrom,
  harnessOverrides,
  roleOverrides,
  breakpoints,
  mode: chosenMode,
  onModeChange,
  startDisabled = false,
}: {
  /** The header always requests a mock run, independently of the panel's prepared mode. */
  permissionMode?: PermissionMode | undefined;
  permissionPicker?: ReactNode;
  startMock?: Ref<() => void>;
  onOpen?: () => void;
  modelConnections?: ReactNode;
  onStarted?: (runId: string) => void;
  beforeStart?: () => Promise<SavedRevision | CorralDefinition | null>;
  /** null while a required pinned revision cannot yet be checked. */
  validation?: DraftCompilation | null;
  onShowProblems?: (() => void) | undefined;
  onOpenConversation?: (() => Promise<void>) | undefined;
  /** The runtime can call real models; the person chooses per run (default: simulated). */
  liveAvailable?: boolean;
  /** The earlier version the next run starts from, with a label for it. */
  startFrom?: (StartFrom & { label: string }) | null;
  onClearStartFrom?: () => void;
  harnessOverrides?: HarnessOverrides;
  roleOverrides?: RoleRunOverrides;
  /** Steps the run pauses before. */
  breakpoints?: readonly string[];
  mode?: 'mock' | 'live';
  onModeChange?: (mode: 'mock' | 'live') => void;
  /** A shared save may still be pending after a settings detour. */
  startDisabled?: boolean;
}) {
  const t = useTranslations('Run');
  const codeText = useTranslations('Validation.codes');
  const { editor, session } = useStudioStores();
  const draft = useStore(editor, (s) => s.draft);
  const running = useStore(
    session,
    (s) => s.projection !== null && !TERMINAL_RUN_STATUSES.has(s.projection.status),
  );
  const [starting, setStarting] = useState(false);
  const [localMode, setLocalMode] = useState<'mock' | 'live'>('mock');
  const mode = chosenMode ?? localMode;
  const setMode = onModeChange ?? setLocalMode;
  const unavailable = mode === 'live' && !liveAvailable;
  const compiled = useMemo(
    () => (validation === undefined ? compileDraft(draft) : validation),
    [draft, validation],
  );
  const execution = compiled?.executionDefinition;
  const startingRef = useRef(false);
  // A test run has no session, and check steps run only in a session's working copy.
  const needsSession =
    execution?.nodes.some((n) => n.type === 'decision' && n.mode === 'check') ?? false;

  const start = async (requested: 'mock' | 'live') => {
    if (startingRef.current) return;
    if (running) {
      onOpen?.();
      return;
    }
    if (startDisabled) return;
    if (compiled && !compiled.definition) {
      onShowProblems?.();
      return;
    }
    if (!compiled?.runnable || !compiled.definition || needsSession) {
      onOpen?.();
      return;
    }
    if (requested === 'live' && !liveAvailable) return;
    startingRef.current = true;
    setStarting(true);
    try {
      const source = beforeStart ? await beforeStart() : undefined;
      if (source === null) return;
      onOpen?.();
      await session
        .getState()
        .start(
          source && 'nodes' in source ? source : compiled.definition,
          source && 'corralId' in source ? source : undefined,
          requested,
          startFrom
            ? { runId: startFrom.runId, artifactVersionId: startFrom.artifactVersionId }
            : undefined,
          harnessOverrides,
          roleOverrides,
          breakpoints,
          permissionMode,
        );
      const runId = session.getState().runId;
      if (runId) onStarted?.(runId);
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };
  useImperativeHandle(startMock, () => () => void start('mock'));

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        {permissionPicker}
        <Button
          type="button"
          onClick={() => void start(mode)}
          disabled={
            !compiled?.runnable ||
            needsSession ||
            running ||
            starting ||
            unavailable ||
            startDisabled
          }
          variant="primary"
        >
          {starting ? t('starting') : t(mode === 'live' ? 'startLive' : 'startMock')}
        </Button>
      </div>
      {/* The test run always stays outside a conversation. */}
      <p data-testid="run-scope" className="text-caption text-muted-foreground">
        {t(beforeStart ? 'scopeSaved' : 'scopeDraft')}
      </p>
      {startFrom ? (
        <div
          data-testid="start-from"
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-primary/50 bg-primary/10 px-2 py-1 text-caption"
        >
          <span>{t('startFrom', { label: startFrom.label, runId: startFrom.runId })}</span>
          <Button type="button" onClick={onClearStartFrom} variant="ghost">
            {t('clearStartFrom')}
          </Button>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
        <Select
          label={t('agents')}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'mock', label: t('modeMock') },
            { value: 'live', label: t('modeLive') },
          ]}
        />
        {mode === 'live' ? modelConnections : null}
      </div>
      {compiled?.diagnostics.some((issue) => issue.code === 'SPAWNS_CAPPED') ? (
        <p className="text-caption text-muted-foreground">{codeText('SPAWNS_CAPPED')}</p>
      ) : null}
      {unavailable ? (
        <p role="alert" className="text-caption text-muted-foreground">
          {t('liveUnavailable')}
        </p>
      ) : null}
      {compiled && !compiled.runnable ? (
        <p className="text-caption text-muted-foreground">
          {compiled.definition
            ? compiled.runtimeLimits.map((issue) => issue.message).join(' ') || t('notRunnableHere')
            : t('notRunnable')}
          {onShowProblems && !compiled.definition ? (
            <Button variant="ghost" onClick={onShowProblems}>
              {t('viewProblems')}
            </Button>
          ) : null}
        </p>
      ) : needsSession ? (
        <div className="grid justify-items-start gap-1 text-caption text-muted-foreground">
          <p>{t('checksNeedSession')}</p>
          {onOpenConversation ? (
            <Button
              variant="secondary"
              disabled={startDisabled}
              onClick={() => void onOpenConversation()}
            >
              {t('openTeamConversation')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
