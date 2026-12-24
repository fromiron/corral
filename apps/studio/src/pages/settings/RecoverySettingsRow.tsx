import { ApiError, RunRecoveryApi } from '@corral/client';
import { Button, Skeleton, Switch } from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useRecoverySettings } from '../../workbench/recoveryData.ts';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';

export function RecoverySettingsRow() {
  const t = useTranslations('InterruptedWork');
  const generic = useTranslations('PullRequests.commentWatch');
  const files = useTranslations('Files');
  const target = useSettingsRowTarget();
  const api = useServerApi(RunRecoveryApi);
  const [version, refresh] = useState(0);
  const read = useRecoverySettings(version);
  const [saved, setSaved] = useState<Awaited<ReturnType<RunRecoveryApi['save']>> | null>(null);
  const current =
    saved && (!read.value || saved.revision > read.value.revision) ? saved : read.value;
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [issue, setIssue] = useState<'conflict' | 'writeFailed' | null>(null);
  const errorId = useId();
  const ready = read.state === 'ready' && !busy;
  const toggle = async () => {
    if (!ready || !api || !current || pending.current) return;
    setIssue(null);
    pending.current = true;
    setBusy(true);
    try {
      setSaved(await api.save(current.revision, !current.autoResumeInterruptedRuns));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        setIssue(
          error instanceof ApiError && error.code === 'REVISION_CONFLICT'
            ? 'conflict'
            : 'writeFailed',
        );
        refresh((n) => n + 1);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const readFailed = read.state === 'failed' && read.error?.status !== 401;
  const problem = readFailed
    ? generic('readFailed')
    : issue === 'conflict'
      ? t('conflict')
      : issue
        ? generic('writeFailed')
        : null;
  return (
    <section {...target('auto-resume')} className="settings-row">
      <div>
        <h3>{t('setting')}</h3>
        {problem ? (
          <div className="flex flex-wrap items-center gap-2">
            <p role="alert" id={errorId}>
              {problem}
            </p>
            {readFailed ? (
              <Button size="compact" variant="tertiary" onClick={() => refresh((n) => n + 1)}>
                {files('retry')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {current ? (
        <Switch
          label={t('setting')}
          checked={current.autoResumeInterruptedRuns}
          aria-busy={busy}
          aria-disabled={!ready}
          aria-describedby={problem ? errorId : undefined}
          className="-mr-3 [&>span:last-child]:sr-only"
          onToggle={() => void toggle()}
        />
      ) : read.state === 'loading' ? (
        <Skeleton className="h-5 w-9" aria-hidden />
      ) : null}
    </section>
  );
}
