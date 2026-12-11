import { fontWeights } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import type { WorkspacesClient } from '../demo/workspaces-client.ts';
import { useReading } from './reading.ts';
import { attributedPaths, inspectionTarget } from './traceInspection.ts';

export function TraceCallFiles({
  workspaces,
  sessionId,
  runId,
  toolCallId,
}: {
  workspaces: Pick<WorkspacesClient, 'changes'>;
  sessionId: string;
  runId: string;
  toolCallId: string;
}) {
  const t = useTranslations('ReviewScope');
  const read = useReading(inspectionTarget(sessionId, runId, toolCallId), '', () =>
    workspaces.changes(sessionId, { kind: 'call', runId, toolCallId }),
  );
  const paths = read.state === 'ready' ? attributedPaths(read.value) : [];
  return paths.length ? (
    <div className="grid min-w-0 gap-1" data-trace-confirmed-files>
      <h3
        className="text-caption text-muted-foreground"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('confirmedFiles')}
      </h3>
      <ul className="grid min-w-0 gap-0.5">
        {paths.map((path) => (
          <li key={path} className="wrap-anywhere font-mono text-caption">
            {path}
          </li>
        ))}
      </ul>
    </div>
  ) : (
    <p className="text-caption text-muted-foreground">
      {read.state === 'loading'
        ? t('checkingFiles')
        : read.state === 'failed' || read.value.unavailable
          ? t('fileEvidenceUnavailable')
          : read.value.callEvidence?.kind === 'command_window'
            ? t('commandWindow')
            : t('noConfirmedFiles')}
    </p>
  );
}
