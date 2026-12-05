import { Button } from '@corral/react/components';
import { Download } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';

const fileName = (runId: string) =>
  `corral-replay-${runId.replace(/[^A-Za-z0-9_-]/g, '').slice(-24) || 'run'}.json`;

export function ExportReplayButton({
  runId,
  size,
}: {
  runId: string;
  size?: 'compact' | undefined;
}) {
  const t = useTranslations('ReplayArchive');
  const { workspaces } = useServices();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!workspaces) return null;
  const save = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const archive = await workspaces.exportRunArchive(runId);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(archive, null, 2)], { type: 'application/json' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName(runId);
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Button
        variant="tertiary"
        leadingIcon={Download}
        disabled={busy}
        onClick={() => void save()}
        {...(size ? { size } : {})}
      >
        {t('export')}
      </Button>
      {failed ? (
        <span role="alert" className="text-caption text-destructive">
          {t('exportFailed')}
        </span>
      ) : null}
    </span>
  );
}
