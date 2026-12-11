import type { ChangeSetView } from '@corral/client';
import { Button, FileChangeRow } from '@corral/react/components';
import { FileDiff } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { reviewSessionSearch } from './panels/routes.ts';
import { isAbsent } from './runResult.ts';

const FILES_SHOWN = 8;

/** Fixed start/end trees; never capture a new snapshot just to show a summary. */
export function RunChanges({
  sessionId,
  runId,
  absent,
  children,
}: {
  sessionId: string;
  runId: string;
  absent?: ReactNode;
  children?: ReactNode;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('Desktop');
  const tf = useTranslations('Files');
  const tw = useTranslations('Workbench');
  const ts = useTranslations('Sessions');
  const tr = useTranslations('RunResult');
  const [changes, setChanges] = useState<ChangeSetView | null>(null);
  const [failure, setFailure] = useState<'absent' | 'failed' | null>(null);
  const [retry, setRetry] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    void retry;
    let current = true;
    setChanges(null);
    setFailure(null);
    void workspaces
      ?.changes(sessionId, { kind: 'run', runId })
      .then((value) => {
        if (!current) return;
        if (value.unavailable === 'no_workspace') setFailure('absent');
        else setChanges(value);
      })
      .catch((cause: unknown) => {
        if (current) setFailure(isAbsent(cause) ? 'absent' : 'failed');
      });
    return () => {
      current = false;
    };
  }, [workspaces, sessionId, runId, retry]);
  if (failure === 'absent' && absent !== undefined) return absent;
  const files = changes && !changes.unavailable ? changes.files : [];
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  const unknown = files.filter((file) => file.additions === null || file.deletions === null).length;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-caption">
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="tertiary"
          data-testid="run-change-summary"
          render={
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId }}
              search={reviewSessionSearch({ scope: 'run', runId })}
            />
          }
        >
          <FileDiff />
          {changes?.unavailable
            ? tf('noBaseline')
            : changes
              ? files.length
                ? `${tw('changeCount', { count: files.length })} · +${files.reduce((sum, file) => sum + (file.additions ?? 0), 0)} −${files.reduce((sum, file) => sum + (file.deletions ?? 0), 0)}`
                : tw('changeCount', { count: 0 })
              : ts('reviewChanges')}
        </Button>
        {unknown > 0 ? (
          <span className="text-muted-foreground">{t('uncountedChanges', { count: unknown })}</span>
        ) : null}
        {failure ? (
          <Button variant="ghost" onClick={() => setRetry((value) => value + 1)}>
            {t('retryChanges')}
          </Button>
        ) : null}
      </div>
      {shown.length ? (
        <ul className="m-0 flex w-full min-w-0 list-none flex-col gap-0.5 p-0">
          {shown.map((file) => (
            <li key={file.path} className="min-w-0">
              <FileChangeRow
                file={file}
                data-review-file={file.path}
                render={
                  <Link
                    to="/sessions/$sessionId"
                    params={{ sessionId }}
                    search={reviewSessionSearch({ scope: 'run', runId, file: file.path })}
                  />
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
      {files.length > shown.length ? (
        <Button variant="ghost" onClick={() => setAll(true)}>
          {tr('more', { count: files.length - shown.length })}
        </Button>
      ) : null}
    </div>
  );
}
