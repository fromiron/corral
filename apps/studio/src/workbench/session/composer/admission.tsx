import type { PaddockSetup, WorkspacesApi, WorktreeView } from '@corral/client';
import type { WorktreeSourceReason } from '@corral/contracts';
import {
  type ActivityBarLine,
  Banner,
  BannerActions,
  BannerTitle,
  Button,
} from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { createFromBranch, unavailableBase, worktreeFailure } from '../../gitBrowseData.ts';
import { SetupOutput } from '../../PaddockSetupStatus.tsx';
import { readWorkspaceAgain } from '../../workspaceEvents.ts';

export const SETUP_POLL_MS = 1000;

export type AdmissionStep = { kind: 'making' } | { kind: 'setup'; setup: PaddockSetup };

export type AdmissionEnd =
  | { kind: 'ready' }
  | { kind: 'gone' }
  | {
      kind: 'unmade';
      message: string;
      baseMissing?: true;
      sourceFailure?: WorktreeSourceReason | undefined;
    }
  | { kind: 'unset'; setup: PaddockSetup | null; message: string | null };

export interface AdmissionDeps {
  workspaces: Pick<WorkspacesApi, 'worktree' | 'createWorktree' | 'setup' | 'startSetup'>;
  sessionId: string;
  baseRef?: string | undefined;
  retrySetup: boolean;
  newOperationId: () => string;
  wait: (ms: number) => Promise<void>;
  live: () => boolean;
  onStep: (step: AdmissionStep) => void;
  onMade: (copy: WorktreeView) => void;
}

const usable = (copy: WorktreeView | null): copy is WorktreeView =>
  Boolean(copy && !copy.missing && !copy.removedAt);

const messageOf = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

export async function admitWorktree(deps: AdmissionDeps): Promise<AdmissionEnd> {
  const { workspaces, sessionId } = deps;
  let copy: WorktreeView | null;
  try {
    copy = await workspaces.worktree(sessionId);
    if (!usable(copy)) {
      deps.onStep({ kind: 'making' });
      try {
        copy = await createFromBranch(workspaces, sessionId, deps.baseRef);
        deps.onMade(copy);
      } catch (failure) {
        copy = await workspaces.worktree(sessionId).catch(() => null);
        if (!usable(copy)) throw failure;
      }
    }
  } catch (failure) {
    return {
      kind: 'unmade',
      message: messageOf(failure),
      sourceFailure: worktreeFailure(failure),
      ...(unavailableBase(deps.baseRef, failure) ? { baseMissing: true as const } : {}),
    };
  }
  const generation = copy.copyGeneration;
  let setup = copy.setup;
  if (deps.retrySetup && setup && setup.state !== 'running' && setup.state !== 'succeeded') {
    try {
      const { target } = await workspaces.setup(sessionId, setup.operationId);
      setup = await workspaces.startSetup(sessionId, {
        operationId: deps.newOperationId(),
        target,
      });
    } catch (failure) {
      return { kind: 'unset', setup, message: messageOf(failure) };
    }
  }
  while (setup?.state === 'running') {
    deps.onStep({ kind: 'setup', setup });
    await deps.wait(SETUP_POLL_MS);
    if (!deps.live()) return { kind: 'gone' };
    const now = await workspaces.worktree(sessionId).catch(() => undefined);
    if (now === undefined) continue;
    if (!usable(now) || now.copyGeneration !== generation)
      return { kind: 'unset', setup: null, message: null };
    setup = now.setup;
  }
  if (setup && setup.state !== 'succeeded') return { kind: 'unset', setup, message: null };
  return { kind: 'ready' };
}

export interface AdmissionFailure {
  line: string;
  setup: PaddockSetup | null;
  readOnly: boolean;
}

interface Output {
  operationId: string;
  text: string | null;
  failure: string | null;
}

const newOperationId = () => `setup_${crypto.randomUUID().replaceAll('-', '')}`;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useWorktreeAdmission(sessionId: string, mounted: { current: boolean }) {
  const { workspaces } = useServices();
  const tc = useTranslations('Composer');
  const tf = useTranslations('Files');
  const tg = useTranslations('Git');
  const [state, setState] = useState<{
    sessionId: string;
    baseRef?: string;
    step: AdmissionStep | null;
    failure: AdmissionFailure | null;
    output: Output | null;
  } | null>(null);
  const made = useRef<{ sessionId: string; generation: number } | null>(null);
  const outputFor = useRef<string | null>(null);
  const own = state?.sessionId === sessionId ? state : null;
  const patch = (change: Partial<NonNullable<typeof state>>) =>
    setState((previous) => ({
      ...(previous?.sessionId === sessionId
        ? previous
        : { step: null, failure: null, output: null }),
      sessionId,
      ...change,
    }));
  const madeHere = () => (made.current?.sessionId === sessionId ? made.current.generation : null);

  const readOutput = async (operationId: string) => {
    if (!workspaces) return;
    outputFor.current = operationId;
    let shown: Output;
    try {
      const detail = await workspaces.setup(sessionId, operationId);
      shown = { operationId, text: detail.output.text, failure: null };
    } catch (failure) {
      shown = { operationId, text: null, failure: messageOf(failure) };
    }
    if (mounted.current && outputFor.current === operationId) patch({ output: shown });
  };

  const setupLine = (setup: PaddockSetup) =>
    tc('workPlace.setupFailed', {
      reason: setup.state === 'uncertain' ? 'other' : (setup.reason ?? 'other'),
      code: setup.exitCode ?? '',
    });

  const admit = async (): Promise<boolean> => {
    if (!workspaces) return false;
    const retrySetup = Boolean(own?.failure);
    patch({ failure: null });
    const end = await admitWorktree({
      workspaces,
      sessionId,
      baseRef: own?.baseRef,
      retrySetup,
      newOperationId,
      wait,
      live: () => mounted.current,
      onStep: (step) => {
        patch({ step });
        if (step.kind === 'setup' && outputFor.current) void readOutput(step.setup.operationId);
      },
      onMade: (copy) => {
        made.current = { sessionId, generation: copy.copyGeneration };
        readWorkspaceAgain();
      },
    });
    if (!mounted.current || end.kind === 'gone') return false;
    if (end.kind === 'ready') {
      made.current = null;
      outputFor.current = null;
      patch({ step: null, failure: null, output: null });
      return true;
    }
    const line =
      end.kind === 'unmade'
        ? end.sourceFailure
          ? tg(`sourceFailure.${end.sourceFailure}`)
          : end.baseMissing
            ? tg('baseMissing')
            : tc('workPlace.createFailed', { message: end.message })
        : end.message !== null
          ? `${tc('workPlace.setupFailed', { reason: 'other', code: '' })} ${end.message}`
          : end.setup
            ? setupLine(end.setup)
            : tc('workPlace.setupFailed', { reason: 'other', code: '' });
    const setup = end.kind === 'unset' ? end.setup : null;
    patch({
      step: null,
      failure: { line, setup, readOnly: end.kind === 'unmade' || madeHere() !== null },
    });
    if (setup && outputFor.current) void readOutput(setup.operationId);
    return false;
  };

  const dropCopy = async (): Promise<boolean> => {
    const generation = madeHere();
    if (generation !== null && workspaces) {
      try {
        await workspaces.removeWorktree(sessionId, generation);
      } catch (failure) {
        if (mounted.current && own?.failure)
          patch({
            failure: {
              ...own.failure,
              line: tc('workPlace.removeFailed', { message: messageOf(failure) }),
            },
          });
        return false;
      }
      made.current = null;
      readWorkspaceAgain();
    }
    outputFor.current = null;
    if (mounted.current) patch({ step: null, failure: null, output: null });
    return true;
  };

  const clear = () => {
    if (!own?.failure && !own?.output) return;
    outputFor.current = null;
    patch({ failure: null, output: null });
  };

  const shownSetup = own?.step?.kind === 'setup' ? own.step.setup : (own?.failure?.setup ?? null);
  const openOutput = () => {
    if (shownSetup) void readOutput(shownSetup.operationId);
  };

  const line: ActivityBarLine | null =
    own?.step?.kind === 'making'
      ? { glyph: 'running', tone: 'active', text: tc('workPlace.making'), shimmer: true }
      : own?.step?.kind === 'setup'
        ? {
            glyph: 'running',
            tone: 'active',
            text: tf('setupRunning'),
            shimmer: true,
            startedAt: Date.parse(own.step.setup.startedAt),
            action: { label: tc('workPlace.openOutput'), onClick: openOutput },
          }
        : null;

  return {
    baseRef: own?.baseRef ?? '',
    chooseBase: (baseRef: string) => patch({ baseRef, failure: null }),
    busy: Boolean(own?.step),
    failure: own?.failure ?? null,
    line,
    output: own?.output ? (
      <SetupOutput
        text={own.output.text}
        failure={own.output.failure}
        onRetry={openOutput}
        className="mx-3 mb-1"
      />
    ) : null,
    openOutput,
    admit,
    dropCopy,
    clear,
  };
}

export function AdmissionFailed({
  failure,
  disabled,
  onOutput,
  onRetry,
  onReadOnly,
}: {
  failure: AdmissionFailure;
  disabled: boolean;
  onOutput: () => void;
  onRetry: () => void;
  onReadOnly: () => void;
}) {
  const tc = useTranslations('Composer');
  return (
    <Banner data-testid="worktree-admission-failed" status="error" contrast="high">
      <BannerTitle>{failure.line}</BannerTitle>
      <BannerActions>
        {failure.setup ? (
          <Button variant="tertiary" onClick={onOutput}>
            {tc('workPlace.openOutput')}
          </Button>
        ) : null}
        <Button variant="secondary" disabled={disabled} onClick={onRetry}>
          {tc('workPlace.tryAgain')}
        </Button>
        {failure.readOnly ? (
          <Button variant="tertiary" disabled={disabled} onClick={onReadOnly}>
            {tc('workPlace.sendDirect')}
          </Button>
        ) : null}
      </BannerActions>
    </Banner>
  );
}
