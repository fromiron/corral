import { failureSentence, useFailureText } from '@corral/react';
import { Button, cn, fontWeights, Input } from '@corral/react/components';
import { useCallback, useEffect, useId, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { type CloneOperation, projectRequest } from '../projects-api.ts';

const ABOUT_THE_FOLDER = new Set(['cloneExists', 'cloneUnwritable']);

function cloneProgress(
  recorded: string,
  t: ReturnType<typeof useTranslations<'GitClone'>>,
  format: ReturnType<typeof useFormatter>,
): string {
  const phase = t(recorded.startsWith('Checking out') ? 'state.checkingOut' : 'state.receiving');
  const percent = /(\d{1,3})%/.exec(recorded)?.[1];
  return percent ? `${phase} ${format.number(Number(percent) / 100, { style: 'percent' })}` : phase;
}

export interface GitCloneDraft {
  source: string;
  destination: string;
}

export function GitCloneFolder({
  onSelect,
  draft,
  onDraftChange,
}: {
  onSelect(path: string): void;
  draft?: GitCloneDraft;
  onDraftChange?(draft: GitCloneDraft): void;
}) {
  const t = useTranslations('GitClone');
  const format = useFormatter();
  const failureText = useFailureText();
  const folderRefusalId = useId();
  const [own, setOwn] = useState<GitCloneDraft>({ source: '', destination: '' });
  const { source, destination } = draft && onDraftChange ? draft : own;
  const change = draft && onDraftChange ? onDraftChange : setOwn;
  const [operations, setOperations] = useState<CloneOperation[]>([]);
  const [error, setError] = useState('');
  const [folderRefusal, setFolderRefusal] = useState('');
  const [busy, setBusy] = useState(false);
  const setSource = (value: string) => change({ source: value, destination });
  const setDestination = (value: string) => {
    setFolderRefusal('');
    change({ source, destination: value });
  };
  const refresh = useCallback(async () => {
    try {
      setOperations(
        (await projectRequest<{ operations: CloneOperation[] }>('/project-clones')).operations,
      );
    } catch (e) {
      setError(failureText(e, t('loadFailed')));
    }
  }, [t, failureText]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const running = operations.some((op) => op.state === 'running');
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => void refresh(), 1000);
    return () => clearInterval(interval);
  }, [running, refresh]);
  return (
    <details className="fill-group p-3 text-body">
      <summary className="cursor-pointer" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('title')}
      </summary>
      <div className="mt-3 flex flex-col gap-2">
        <p className="text-caption text-muted-foreground">{t('intro')}</p>
        <label className="flex flex-col gap-1 text-caption">
          {t('source')}
          <Input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="https://github.com/owner/repository.git"
            spellCheck={false}
          />
        </label>
        <label className="flex flex-col gap-1 text-caption">
          {t('destination')}
          <Input
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            spellCheck={false}
            aria-invalid={folderRefusal ? true : undefined}
            aria-describedby={folderRefusal ? folderRefusalId : undefined}
          />
          {folderRefusal ? (
            <span id={folderRefusalId} role="alert" className="text-danger">
              {folderRefusal}
            </span>
          ) : null}
        </label>
        <Button
          type="button"
          size="compact"
          className="self-start"
          disabled={busy || !source.trim() || !destination.trim()}
          onClick={async () => {
            setBusy(true);
            setError('');
            setFolderRefusal('');
            try {
              await projectRequest('/project-clones', {
                commandId: `clone_${crypto.randomUUID()}`,
                source: source.trim(),
                destination: destination.trim(),
              });
              await refresh();
            } catch (e) {
              const said = failureText(e, t('startFailed'));
              if (ABOUT_THE_FOLDER.has(failureSentence(e))) setFolderRefusal(said);
              else setError(said);
            } finally {
              setBusy(false);
            }
          }}
        >
          {t('start')}
        </Button>
        <ul className="flex flex-col gap-2">
          {operations
            .slice(-6)
            .reverse()
            .map((op) => (
              <li
                key={op.id}
                className="flex flex-wrap items-center gap-2 border-t border-border pt-2"
              >
                <div className="min-w-0 flex-1 text-caption">
                  <div className="truncate" title={op.destination}>
                    {op.destination}
                  </div>
                  <span
                    role={op.state === 'running' ? 'status' : undefined}
                    className={cn(
                      'wrap-anywhere',
                      op.state === 'failed' || op.state === 'interrupted'
                        ? 'text-danger'
                        : 'text-muted-foreground',
                    )}
                  >
                    {op.state === 'running'
                      ? cloneProgress(op.progress, t, format)
                      : op.state === 'completed'
                        ? t('state.completed')
                        : op.state === 'interrupted'
                          ? t('state.interrupted')
                          : failureText(
                              op.error ?? {
                                code:
                                  op.state === 'cancelled'
                                    ? 'GIT_CLONE_CANCELLED'
                                    : 'GIT_CLONE_FAILED',
                              },
                            )}
                  </span>
                </div>
                {op.state === 'running' ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={async () => {
                      try {
                        await projectRequest(`/project-clones/${op.id}/cancel`, {});
                        await refresh();
                      } catch (e) {
                        setError(failureText(e, t('cancelFailed')));
                      }
                    }}
                  >
                    {t('cancel')}
                  </Button>
                ) : null}
                {op.state === 'completed' ? (
                  <Button
                    type="button"
                    variant="tertiary"
                    size="compact"
                    onClick={() => onSelect(op.destination)}
                  >
                    {t('use')}
                  </Button>
                ) : null}
                {op.state !== 'running' &&
                op.state !== 'completed' &&
                op.partialDirectory &&
                op.cleanupConfirmed ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="compact"
                    onClick={async () => {
                      try {
                        await projectRequest(`/project-clones/${op.id}/remove-partial`, {});
                        await refresh();
                      } catch (e) {
                        setError(failureText(e, t('cleanupFailed')));
                      }
                    }}
                  >
                    {t('removePartial')}
                  </Button>
                ) : null}
              </li>
            ))}
        </ul>
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}
