import { Button } from '@corral/react/components';
import { GitBranch } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';

export function RunForkOrigin({
  sessionId,
  runId,
  originRunId,
  step,
  filesFromThen,
  round,
}: {
  sessionId: string | null;
  runId: string;
  originRunId: string;
  step: string | null;
  filesFromThen: boolean;
  round: number | null;
}) {
  const t = useTranslations('RunPage');
  const rounds = useTranslations('LoopRounds');
  return (
    <section
      aria-label={t('forkOriginLabel')}
      data-testid="run-fork-origin"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 text-caption"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">
          {step === null
            ? t(filesFromThen ? 'againLineThen' : 'againLine')
            : round !== null
              ? rounds('origin', { step, round })
              : t(filesFromThen ? 'forkLineThen' : 'forkLine', { step })}
        </span>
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
