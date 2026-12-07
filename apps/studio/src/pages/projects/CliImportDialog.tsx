import type { CliImportCandidate, CliImportScan } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@corral/react/components';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { IMPORTED_HISTORY_ROW } from '../../workbench/ImportedHistory.tsx';

export function CliImportDialog({
  projectId,
  linked,
  onClose,
}: {
  projectId: string;
  linked: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('CliImport');
  const format = useFormatter();
  const router = useRouter();
  const { cliImports } = useServices();
  const dismissed = useRef(false);
  const [result, setResult] = useState<CliImportScan | null>(null);
  const [busy, setBusy] = useState<'scanning' | 'importing' | null>(null);
  const [error, setError] = useState<'scanFailed' | 'importFailed' | null>(null);
  const scan = async () => {
    if (!cliImports || busy) return;
    setError(null);
    setResult(null);
    setBusy('scanning');
    try {
      setResult(await cliImports.scanCliSessions(projectId));
    } catch {
      setError('scanFailed');
    } finally {
      setBusy(null);
    }
  };
  const bringIn = async (candidate: CliImportCandidate) => {
    if (!cliImports || busy) return;
    setError(null);
    setBusy('importing');
    const from = router.state.location.href;
    try {
      const session = await cliImports.importCliSession(projectId, candidate.candidateId);
      if (dismissed.current || router.state.location.href !== from) return;
      onClose();
      await router.navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: session.sessionId },
        search: { message: IMPORTED_HISTORY_ROW, compose: true },
      });
    } catch {
      setError('importFailed');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        dismissed.current = true;
        onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t(linked ? 'description' : 'linkProject')}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3" aria-busy={Boolean(busy)}>
            {linked ? (
              <Button
                variant={result ? 'tertiary' : 'primary'}
                className="justify-self-start"
                disabled={Boolean(busy)}
                onClick={() => void scan()}
              >
                {t(busy === 'scanning' ? 'scanning' : 'scan')}
              </Button>
            ) : null}
            {busy === 'importing' ? (
              <p role="status" className="text-caption text-muted-foreground">
                {t(busy)}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-caption text-destructive">
                {t(error)}
              </p>
            ) : null}
            {result ? (
              <>
                <p role="status" className="text-caption text-muted-foreground">
                  {t(result.candidates.length ? 'found' : 'empty', {
                    count: result.candidates.length,
                  })}
                  {result.limited ? ` ${t('limited')}` : null}
                </p>
                <ul className="m-0 list-none divide-y divide-border p-0">
                  {result.candidates.map((candidate) => (
                    <li
                      key={candidate.candidateId}
                      className="flex flex-wrap items-center justify-between gap-2 py-2"
                    >
                      <div className="grid min-w-0 flex-1 gap-1">
                        <span className="break-words text-body">{candidate.title}</span>
                        <span className="text-caption text-muted-foreground">
                          {t(`source.${candidate.source}`)}
                          {' · '}
                          <time dateTime={candidate.observedAt}>
                            {format.dateTime(new Date(candidate.observedAt), {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })}
                          </time>
                          {candidate.omittedMessageCount > 0
                            ? ` · ${t('truncated', { count: candidate.omittedMessageCount })}`
                            : null}
                        </span>
                      </div>
                      <Button
                        variant="secondary"
                        disabled={Boolean(busy)}
                        aria-label={t('importNamed', { name: candidate.title })}
                        onClick={() => void bringIn(candidate)}
                      >
                        {t('import')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}
