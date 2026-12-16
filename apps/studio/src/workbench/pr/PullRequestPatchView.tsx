import type { PullRequestDiff } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { TruncationNotice } from './PullRequestMetadata.tsx';

function lineColor(line: string) {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'bg-success/10 text-success';
  if (line.startsWith('-') && !line.startsWith('---')) return 'bg-destructive/10 text-destructive';
  if (line.startsWith('@@')) return 'bg-muted text-muted-foreground';
  return undefined;
}

export function PullRequestPatchView({ diff }: { diff: PullRequestDiff }) {
  const t = useTranslations('PrPanel');
  const { file } = diff;
  return (
    <section className="min-w-0 space-y-2 rounded-xl border border-border bg-surface-3 p-3 text-caption">
      {diff.truncated || file?.incomplete ? (
        <TruncationNotice reason={file?.reason?.trim() || diff.reason} />
      ) : null}
      {file?.binary ? (
        t('binary')
      ) : file?.patch ? (
        <pre className="m-0 max-w-full overflow-x-auto whitespace-pre font-mono">
          <code className="flex w-max min-w-full flex-col">
            {Array.from(file.patch.matchAll(/[^\n]*\n|[^\n]+$/g), (match) => (
              <span key={match.index} className={lineColor(match[0])}>
                {match[0]}
              </span>
            ))}
          </code>
        </pre>
      ) : (
        t('missing')
      )}
    </section>
  );
}
