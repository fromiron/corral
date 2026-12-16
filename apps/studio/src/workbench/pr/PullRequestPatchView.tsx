import type { PullRequestDiff } from '@corral/contracts';
import { useTranslations } from 'use-intl';
export function PullRequestPatchView({ diff }: { diff: PullRequestDiff }) {
  const t = useTranslations('PrPanel');
  const { file } = diff;
  return (
    <section className="min-w-0 space-y-2 rounded-xl border border-border bg-surface-3 p-3 text-caption">
      {diff.truncated || file?.incomplete ? (
        <div className="text-warning">
          {t('truncated', { reason: file?.reason ?? diff.reason ?? '—' })}
        </div>
      ) : null}
      {file?.binary ? (
        t('binary')
      ) : file?.patch ? (
        <pre className="m-0 max-w-full overflow-x-auto whitespace-pre font-mono">{file.patch}</pre>
      ) : (
        t('missing')
      )}
    </section>
  );
}
