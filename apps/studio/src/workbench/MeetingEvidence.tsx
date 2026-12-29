import {
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import { type ArtifactVersionView, validTextAttachments } from '@corral/core';
import { Button } from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import {
  captureMeetingResult,
  type EvidenceRun,
  evidenceRuns,
  resultPreview,
} from './meetingEvidence.ts';
import { useSessionAge } from './useSessionAge.ts';

const ROW = 'w-full flex-col items-stretch gap-0.5 py-2';
const LIST = 'flex max-h-72 min-w-0 flex-col gap-0.5 overflow-y-auto';

/** Lists the project's work runs as it opens, then reads only the chosen run's results. */
export function MeetingEvidencePicker(props: {
  projectId: string;
  value: TextAttachment[];
  onChange(value: TextAttachment[]): void;
  onLoading(loading: boolean): void;
  disabled: boolean;
}) {
  const services = useServices();
  const t = useTranslations('Meetings');
  const age = useSessionAge();
  const latest = useRef({ services, props });
  latest.current = { services, props };
  const epoch = useRef(0);
  const previewEpoch = useRef(0);
  const alive = useRef(true);
  const [runs, setRuns] = useState<EvidenceRun[] | null>(null);
  const [results, setResults] = useState<{
    run: EvidenceRun;
    artifacts: ArtifactVersionView[];
  } | null>(null);
  const [previews, setPreviews] = useState<Record<string, string | null>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const blocked = props.disabled || loading || props.value.length >= TEXT_ATTACHMENT_MAX_COUNT;
  async function read(action: (current: () => boolean) => Promise<void>, always = false) {
    if (blocked && !always) return;
    const owner = ++epoch.current;
    const current = () =>
      alive.current &&
      epoch.current === owner &&
      latest.current.services === services &&
      latest.current.props.projectId === props.projectId;
    setLoading(true);
    setError(false);
    props.onLoading(true);
    try {
      await action(current);
    } catch {
      if (current()) setError(true);
    } finally {
      if (current()) {
        setLoading(false);
        latest.current.props.onLoading(false);
      }
    }
  }
  const list = () =>
    read(async (current) => {
      const [all, sessions] = await Promise.all([
        services.transport.listRuns(),
        services.repository.listSessions(props.projectId),
      ]);
      if (current()) setRuns(evidenceRuns(all, sessions, props.projectId));
    }, true);
  const readPreviews = async (runId: string, artifacts: ArtifactVersionView[]) => {
    const owner = ++previewEpoch.current;
    const stale = () => !alive.current || previewEpoch.current !== owner;
    for (const artifact of artifacts) {
      if (artifact.byteLength > TEXT_ATTACHMENT_MAX_BYTES) continue;
      const text = await services.transport
        .getArtifactText(runId, artifact.artifactVersionId)
        .catch(() => null);
      if (stale()) return;
      setPreviews((shown) => ({
        ...shown,
        [artifact.artifactVersionId]: text === null ? null : resultPreview(text),
      }));
    }
  };
  const chooseRun = (run: EvidenceRun) =>
    read(async (current) => {
      const { projection } = await services.transport.getSnapshot(run.runId);
      if (projection.runId !== run.runId) throw new Error('Run source changed.');
      if (!current()) return;
      const artifacts = Object.values(projection.artifacts).filter(
        (item) => item.submitted && !item.media,
      );
      setPreviews({});
      setResults({ run, artifacts });
      void readPreviews(run.runId, artifacts);
    });
  const back = () => {
    previewEpoch.current += 1;
    setResults(null);
    setPreviews({});
    setError(false);
  };
  const chooseArtifact = (runId: string, artifact: ArtifactVersionView) =>
    read(async (current) => {
      const captured = await captureMeetingResult(services.transport, runId, artifact);
      if (!current() || latest.current.props.disabled) return;
      const next = [
        ...new Map(
          [...latest.current.props.value, captured].map((item) => [textAttachmentKey(item), item]),
        ).values(),
      ];
      if (!validTextAttachments(next)) throw new Error('Invalid evidence captures.');
      latest.current.props.onChange(next);
    });
  // biome-ignore lint/correctness/useExhaustiveDependencies: moving to another source owner invalidates pending reads and choices.
  useEffect(() => {
    alive.current = true;
    epoch.current += 1;
    previewEpoch.current += 1;
    setRuns(null);
    setResults(null);
    setPreviews({});
    setLoading(false);
    setError(false);
    latest.current.props.onLoading(false);
    void list();
    return () => {
      alive.current = false;
      epoch.current += 1;
      previewEpoch.current += 1;
    };
  }, [services, props.projectId]);
  const title = (run: EvidenceRun) => run.title ?? t('evidenceUntitled');
  const previewOf = (artifact: ArtifactVersionView) => {
    if (artifact.byteLength > TEXT_ATTACHMENT_MAX_BYTES) return t('evidenceTooLarge');
    const preview = previews[artifact.artifactVersionId];
    if (preview === undefined) return t('evidencePreviewLoading');
    if (preview === null) return t('evidencePreviewUnavailable');
    return preview || t('evidencePreviewEmpty');
  };
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-body contain-inline-size">
      {results ? (
        <>
          <div className="flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              leadingIcon={ArrowLeft}
              className="shrink-0"
              disabled={loading}
              onClick={back}
            >
              {t('evidenceBack')}
            </Button>
            <span
              className="min-w-0 truncate text-caption text-muted-foreground"
              title={title(results.run)}
            >
              {title(results.run)}
            </span>
          </div>
          {results.artifacts.length ? (
            <ul aria-label={t('evidenceArtifacts')} className={LIST}>
              {results.artifacts.map((artifact) => (
                <li key={artifact.artifactVersionId} className="min-w-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="row"
                    className={ROW}
                    disabled={blocked || artifact.byteLength > TEXT_ATTACHMENT_MAX_BYTES}
                    onClick={() => void chooseArtifact(results.run.runId, artifact)}
                  >
                    <span className="truncate text-foreground">
                      {artifact.name} v{artifact.version}
                    </span>
                    <span className="line-clamp-2 break-words text-caption text-muted-foreground">
                      {previewOf(artifact)}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{t('evidenceEmpty')}</p>
          )}
        </>
      ) : runs?.length ? (
        <ul aria-label={t('evidenceRuns')} className={LIST}>
          {runs.map((run) => (
            <li key={run.runId} className="min-w-0">
              <Button
                type="button"
                variant="ghost"
                size="row"
                className={ROW}
                disabled={blocked}
                onClick={() => void chooseRun(run)}
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-foreground">{title(run)}</span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {t('evidenceRunStatus', { status: run.status })} · {age(run.startedAt)}
                  </span>
                </span>
                <span className="truncate text-caption text-muted-foreground">
                  {run.request ?? t('evidenceRunId', { id: run.runId.slice(-8) })}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : runs ? (
        <p className="text-muted-foreground">{t('evidenceNoRuns')}</p>
      ) : null}
      {loading ? <p role="status">{t('evidenceLoading')}</p> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {t('evidenceFailed')}
        </p>
      ) : null}
      <p className="text-caption text-muted-foreground">{t('evidenceHint')}</p>
    </div>
  );
}
