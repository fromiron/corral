import type { ApiError } from '@corral/client';
import type { ProjectInstructionSource, ProjectInstructionsStatus } from '@corral/contracts';
import {
  Button,
  CopyTextButton,
  RadioGroup,
  RadioItem,
  ScrollArea,
  Tooltip,
  TrustMark,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  conflictCode,
  type ProjectAutomationClient,
  shortHash,
} from '../../workbench/automation.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useReading } from '../../workbench/reading.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { useWorkspaceVersion } from '../../workbench/workspaceEvents.ts';
import { SettingsFormDialog } from './SettingsRow.tsx';

const sources = ['off', 'AGENTS.md', 'CLAUDE.md'] as const;

function previewError(error: ApiError | undefined) {
  switch (error?.reason) {
    case 'unsafe':
    case 'too_large':
    case 'invalid_text':
    case 'unsupported_import':
    case 'missing':
    case 'unlinked':
      return error.reason;
    default:
      return error?.status === 404 ? 'missing' : 'unavailable';
  }
}

export function ProjectInstructions({ projectId }: { projectId: string }) {
  const { automation } = useServices();
  const navigation = useSettingsNavigation();
  const t = useTranslations('ProjectInstructions');
  const shared = useTranslations('SharedConfig.dialog');
  const task = useSettingsTask(`project-instructions:${projectId}`);
  const opener = useRef<HTMLElement | null>(null);
  const [review, select] = useState<ProjectInstructionSource | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState('');
  const workspace = useWorkspaceVersion();
  const read = useReading(projectId, `${workspace}:${attempt}`, async () =>
    automation?.projectInstructions?.(projectId),
  );
  const status = read.value;
  const refresh = () => {
    setError('');
    setAttempt((n) => n + 1);
  };
  if (!automation?.projectInstructions) return null;
  if (!status) {
    return read.state === 'failed' ? (
      <SettingsGroup title={t('title')} bare>
        <p role="alert">{t('unavailable')}</p>
        <Button className="self-start" variant="tertiary" onClick={refresh}>
          {t('refresh')}
        </Button>
      </SettingsGroup>
    ) : null;
  }
  const { approved, state, reason } = status;
  const busy = revoking || read.state === 'loading';
  const revoke = async () => {
    if (!approved || busy || read.state !== 'ready') return;
    setRevoking(true);
    try {
      await task(() => automation.revokeProjectInstructions(projectId, status.revision));
      refresh();
    } catch (failure) {
      if (conflictCode(failure)) refresh();
      setError(conflictCode(failure) ? shared('moved') : t('failed'));
    } finally {
      setRevoking(false);
    }
  };
  const choose = (choice: string) => {
    if (busy || read.state !== 'ready' || review) return;
    if (choice === 'off') return void revoke();
    if (choice !== 'AGENTS.md' && choice !== 'CLAUDE.md') return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError('');
    select(choice);
  };
  const unavailable = reason === 'unlinked';
  return (
    <SettingsGroup
      title={t('title')}
      aria-busy={busy}
      data-project-instructions={state}
      aside={
        state === 'trusted' && approved ? (
          <TrustMark trust={{ state: 'trusted', hash: approved.hash }} />
        ) : state === 'changed' ? (
          <TrustMark trust={{ state: 'changed' }} />
        ) : state === 'unavailable' && approved ? (
          <TrustMark trust={{ state: 'unreadable' }} />
        ) : null
      }
    >
      <div className="settings-row">
        <div className="flex min-w-0 flex-col gap-1">
          <p>{unavailable ? t('unlinked') : t('detail')}</p>
          {state === 'changed' || (reason && !unavailable) ? (
            <p className="text-warning">{t(reason ?? 'changed')}</p>
          ) : null}
          {read.state === 'failed' || error ? (
            <p role="alert" className="text-destructive">
              {error || t('unavailable')}
            </p>
          ) : null}
          {unavailable ? (
            <Button
              variant="tertiary"
              size="compact"
              className="self-start"
              render={<Link {...navigation.link('project', projectId, 'row:folder')} />}
            >
              {t('link')}
            </Button>
          ) : (
            <div className="flex flex-wrap gap-1">
              {approved && state !== 'unavailable' ? (
                <Button
                  variant="tertiary"
                  size="compact"
                  disabled={busy || read.state !== 'ready'}
                  onClick={() => choose(approved.source)}
                >
                  {t(state === 'changed' ? 'review' : 'view')}
                </Button>
              ) : null}
              <Button variant="ghost" size="compact" disabled={busy} onClick={refresh}>
                {t('refresh')}
              </Button>
            </div>
          )}
        </div>
        {!unavailable ? (
          <RadioGroup
            aria-label={t('title')}
            aria-disabled={busy || read.state !== 'ready'}
            value={approved?.source ?? 'off'}
            onValueChange={choose}
          >
            {sources.map((source, index) => (
              <RadioItem
                key={source}
                index={index}
                label={source === 'off' ? t('off') : source}
                value={source}
              />
            ))}
          </RadioGroup>
        ) : null}
      </div>
      {review ? (
        <InstructionReview
          projectId={projectId}
          api={automation}
          status={status}
          source={review}
          opener={opener}
          onClose={() => select(null)}
          refresh={refresh}
        />
      ) : null}
    </SettingsGroup>
  );
}

function InstructionReview({
  projectId,
  api,
  status,
  source,
  opener,
  onClose,
  refresh,
}: {
  projectId: string;
  api: ProjectAutomationClient;
  status: ProjectInstructionsStatus;
  source: ProjectInstructionSource;
  opener: RefObject<HTMLElement | null>;
  onClose: () => void;
  refresh: () => void;
}) {
  const t = useTranslations('ProjectInstructions');
  const shared = useTranslations('SharedConfig.dialog');
  const task = useSettingsTask(`project-instructions:${projectId}`);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<'ready' | 'saving' | 'moved' | 'failed'>('ready');
  const read = useReading(`${projectId}:${source}`, String(attempt), () =>
    api.previewProjectInstructions(projectId, source),
  );
  const file = read.state === 'ready' ? read.value : null;
  const same = file?.trusted === true;
  const save = async () => {
    if (!file || same || state === 'saving' || state === 'moved') return;
    setState('saving');
    try {
      await task(() => api.trustProjectInstructions(projectId, source, file.expectedHash));
      onClose();
      refresh();
    } catch (failure) {
      if (conflictCode(failure)) {
        setState('moved');
        refresh();
      } else setState('failed');
    }
  };
  const retry = () => {
    setState('ready');
    setAttempt((n) => n + 1);
  };
  const error =
    read.state === 'failed'
      ? t(previewError(read.error))
      : state === 'moved'
        ? shared('moved')
        : state === 'failed'
          ? t('failed')
          : '';
  return (
    <SettingsFormDialog
      title={file?.imported ? `${source} → ${file.imported}` : source}
      busy={state === 'saving'}
      dirty={false}
      error={error}
      cancelLabel={same ? t('close') : shared('cancel')}
      submitLabel={same ? null : t('trust')}
      submitDisabled={!file || same || state === 'moved'}
      returnFocus={opener}
      onClose={() => {
        onClose();
        if (status.approved?.source === source && !same) refresh();
      }}
      onSubmit={() => void save()}
    >
      {read.state === 'loading' ? <p role="status">{t('reading')}</p> : null}
      {file ? (
        <>
          {status.approved && !same ? (
            <div className="flex flex-wrap items-center gap-1 text-caption text-muted-foreground">
              {t('previous')} · {status.approved.source} <Hash value={status.approved.hash} />
              {status.approved.source === source && status.approved.hash === file.hash
                ? t('changed')
                : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-caption tabular-nums">
            SHA-256 <Hash value={file.hash} /> · {t('bytes', { count: file.bytes })}
          </div>
          <ScrollArea
            role="region"
            aria-label={file.imported ?? source}
            viewportTabIndex={0}
            viewportClassName="max-h-[45dvh]"
            className="rounded-lg border border-border"
          >
            <pre className="m-0 p-3 text-code whitespace-pre-wrap wrap-anywhere" dir="auto">
              {file.text}
            </pre>
          </ScrollArea>
          <p className="text-caption text-muted-foreground">{t('scope')}</p>
        </>
      ) : null}
      {state === 'moved' || read.state === 'failed' ? (
        <Button
          type="button"
          variant="tertiary"
          size="compact"
          className="self-start"
          onClick={retry}
        >
          {t('refresh')}
        </Button>
      ) : null}
    </SettingsFormDialog>
  );
}

function Hash({ value }: { value: string }) {
  const t = useTranslations('ProjectInstructions');
  return (
    <>
      <Tooltip content={value}>
        <code>{shortHash(value)}</code>
      </Tooltip>
      <CopyTextButton text={value} code label={t('copyHash', { hash: value })} />
    </>
  );
}
