import type { RunResultBundle } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { focusRingOutside } from './index.ts';

export function ComparisonEvidenceBasis({
  bundle,
  name,
}: {
  bundle: RunResultBundle;
  name: string;
}) {
  const t = useTranslations('Compare');
  const changes = bundle.changes;
  return (
    <details
      data-evidence-run={bundle.runId}
      className="min-w-0 max-w-full text-caption text-muted-foreground"
    >
      <summary className={`cursor-pointer break-words rounded-sm ${focusRingOutside}`}>
        {changes.kind === 'snapshot'
          ? t('evidenceRange', { from: changes.from.slice(0, 7), to: changes.to.slice(0, 7) })
          : t('noRecord')}
      </summary>
      {changes.kind === 'unavailable' ? <p>{t('evidenceNoTree')}</p> : null}
      <dl className="mt-1 grid min-w-0 gap-1">
        <div>
          <dt>{t('evidenceFromRun')}</dt>
          <dd className="break-words">
            {name} · <code className="break-all">{bundle.runId}</code>
          </dd>
        </div>
        {changes.kind === 'snapshot' ? (
          <>
            <div>
              <dt>{t('evidenceStart')}</dt>
              <dd>
                <code className="break-all">{changes.from}</code>
              </dd>
            </div>
            <div>
              <dt>{t('evidenceEnd')}</dt>
              <dd>
                <code className="break-all">{changes.to}</code>
              </dd>
            </div>
          </>
        ) : null}
      </dl>
    </details>
  );
}
