import { Button } from '@corral/react/components';
import { GitBranch } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';

export function RunForkOrigin({
  sessionId,
  runId,
  originRunId,
  filesFromThen,
}: {
  sessionId: string | null;
  runId: string;
  originRunId: string;
  filesFromThen: boolean;
}) {
  const t = useTranslations('RunPage');
  return (
    <section
      aria-label={t('forkOriginLabel')}
      data-testid="run-fork-origin"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 text-caption"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{t(filesFromThen ? 'againLineThen' : 'againLine')}</span>
        <span className="text-muted-foreground">·</span>
        <Link to="/runs/$runId" params={{ runId: originRunId }} className="shrink-0 underline">
          {t('forkOrigin')}
        </Link>
      </span>
      <Button
        variant="tertiary"
        size="compact"
        className="ml-auto"
        render={
          <Link
            to="/compare"
            search={{
              ...(sessionId ? { session: sessionId } : {}),
              runs: `${originRunId},${runId}`,
            }}
          />
        }
      >
        {t('compareOrigin')}
      </Button>
    </section>
  );
}
