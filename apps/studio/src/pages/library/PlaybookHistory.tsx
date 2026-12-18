import type { PlaybookFile, PlaybookSnapshot } from '@corral/contracts';
import { playbookRef, type RunStatsRun } from '@corral/core';
import { Button, fontWeights, Select } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { bookKey } from '../../workbench/playbook.ts';
import { useReading } from '../../workbench/reading.ts';

export function PlaybookHistory({
  projectId,
  file,
  book,
}: {
  projectId: string;
  file: PlaybookFile | undefined;
  book: PlaybookSnapshot;
}) {
  const t = useTranslations('Playbooks');
  const { transport } = useServices();
  const [hash, setHash] = useState(book.hash);
  const [revision, retry] = useState(0);
  const versions = useReading(bookKey(book), String(revision), async () =>
    file ? ((await transport.playbookVersions?.(projectId, file.target.scope, book.id)) ?? []) : [],
  );
  const options = (versions.value ?? []).filter(
    (item, index, all) =>
      index === all.findIndex((row) => row.snapshot.hash === item.snapshot.hash),
  );
  const selected = options.find((item) => item.snapshot.hash === hash)?.snapshot ?? book;
  const read = useReading(bookKey(selected), String(revision), () =>
    transport.getRunStats(playbookRef(selected)),
  );
  const stats = read.state === 'ready' ? read.value : null;
  const content = selected.content;
  return (
    <div className="mt-3 grid min-w-0 gap-2 rounded-lg border border-border p-3 text-caption">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {options.length > 1 ? (
          <Select
            label={t('chooseVersion')}
            value={selected.hash}
            onValueChange={setHash}
            options={options.map((item) => ({
              value: item.snapshot.hash,
              label: t('version', {
                n: item.version.revision,
                hash: item.snapshot.hash.slice(0, 8),
              }),
            }))}
          />
        ) : (
          <span>
            {t(`origin.${book.scope}`)} · {book.hash.slice(0, 8)}
          </span>
        )}
        {stats ? <span>{t('requests', { n: stats.runs.length })}</span> : null}
      </div>
      <p className="m-0 text-muted-foreground">
        {[
          content.checkIds.length
            ? t('checkCount', { n: content.checkIds.length })
            : t('noCheckSelected'),
          ...(content.independentReview ? [t('review')] : []),
          ...(content.userApproval ? [t('approval')] : []),
        ].join(' · ')}
      </p>
      {versions.state === 'failed' || read.state === 'failed' ? (
        <p role="alert">
          {t('historyFailed')}{' '}
          <Button size="compact" variant="tertiary" onClick={() => retry((n) => n + 1)}>
            {t('retry')}
          </Button>
        </p>
      ) : null}
      {read.state === 'loading' ? <span role="status">{t('loadingHistory')}</span> : null}
      {stats?.runs.length ? (
        <>
          <span>
            {stats.totalOutputTokens === null
              ? t('unknownTokens')
              : t(stats.partial ? 'partialTokens' : 'tokens', { n: stats.totalOutputTokens })}
          </span>
          <ul className="m-0 grid list-none gap-1 p-0">
            {stats.runs.map((run) => (
              <li key={run.requestId}>
                <HistoryEntry run={run} />
              </li>
            ))}
          </ul>
        </>
      ) : stats ? (
        <span>{t('emptyHistory')}</span>
      ) : null}
    </div>
  );
}

function HistoryEntry({ run }: { run: RunStatsRun }) {
  const t = useTranslations('Playbooks');
  const outcome = useTranslations('WorkResult');
  const format = useFormatter();
  const facts = [
    outcome(run.status),
    t('roundCount', { n: run.rounds }),
    ...(run.checks ? [t('checksPassed', { n: run.checks.passed, total: run.checks.total })] : []),
    ...(run.review ? [`${t('review')} · ${outcome(`verdict.${run.review}`)}`] : []),
    ...(run.goal ? [t(`judgement.${run.goal}`)] : []),
    ...(run.approval ? [t(`decision.${run.approval}`)] : []),
    run.outputTokens === null
      ? t('unknownTokens')
      : t(run.partial ? 'partialTokens' : 'tokens', { n: run.outputTokens }),
  ];
  const label = (
    <>
      <span style={{ fontVariationSettings: fontWeights.semibold }}>
        {format.dateTime(new Date(run.startedAt), { dateStyle: 'medium', timeStyle: 'short' })}
      </span>{' '}
      · {facts.join(' · ')}
    </>
  );
  const className =
    'block break-words rounded-lg py-1 text-foreground hover:underline focus-visible:underline';
  return run.sessionId ? (
    <Link
      className={className}
      to="/sessions/$sessionId"
      params={{ sessionId: run.sessionId }}
      search={{ panel: 'run', run: run.runId, view: 'run' }}
    >
      {label}
    </Link>
  ) : (
    <Link className={className} to="/runs/$runId" params={{ runId: run.runId }}>
      {label}
    </Link>
  );
}
