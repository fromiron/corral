import type { PlaybookCatalog, PlaybookFile, PlaybookSelection } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import type { StudioServices } from '../services.tsx';
import { useServices } from '../services.tsx';
import { bookKey, selectedBook } from './playbook.ts';
import { useReading } from './reading.ts';

export function usePlaybooks(
  transport: StudioServices['transport'] | undefined,
  projectId: string,
  sessionId?: string,
  active = true,
) {
  const [revision, setRevision] = useState(0);
  const read = useReading(
    `${projectId}/${sessionId ?? ''}/${active}`,
    String(revision),
    async () => {
      if (!active || !transport?.playbookCatalog) return null;
      return transport.playbookCatalog(projectId, sessionId);
    },
  );
  return {
    catalog: read.value ?? null,
    failed: read.state === 'failed',
    loading: read.state === 'loading',
    refresh: () => setRevision((n) => n + 1),
  };
}

export function useBookVersion(
  transport: StudioServices['transport'] | undefined,
  projectId: string,
  sessionId: string | undefined,
  choice: PlaybookSelection | null | undefined,
  library: ReturnType<typeof usePlaybooks>,
) {
  const present = choice && selectedBook(choice, library.catalog);
  const saved =
    !present &&
    library.catalog &&
    choice?.kind === 'saved' &&
    (choice.ref.scope === 'project' || choice.ref.scope === 'personal')
      ? choice.ref
      : null;
  const history = useReading(
    saved ? `${projectId}/${sessionId ?? ''}/${bookKey(saved)}` : '',
    '',
    async () => {
      if (
        !saved ||
        !transport?.playbookVersions ||
        (saved.scope !== 'project' && saved.scope !== 'personal')
      )
        return null;
      const versions = await transport.playbookVersions(
        projectId,
        saved.scope,
        saved.id,
        sessionId,
      );
      return versions.find((entry) => bookKey(entry.snapshot) === bookKey(saved))?.snapshot ?? null;
    },
  );
  return {
    snapshot: present ?? history.value ?? null,
    loading: library.loading || (!!saved && history.state === 'loading'),
  };
}

export function PlaybookIssues({
  catalog,
  failed,
  refresh,
}: {
  catalog: PlaybookCatalog | null;
  failed: boolean;
  refresh: () => void;
}) {
  const t = useTranslations('Playbooks');
  if (failed)
    return (
      <p role="alert" className="flex flex-wrap items-center gap-1 text-caption text-danger">
        {t('loadFailed')}
        <Button size="compact" variant="tertiary" onClick={refresh}>
          {t('retry')}
        </Button>
      </p>
    );
  if (!catalog?.issues.length) return null;
  return (
    <details className="mt-2 text-caption">
      <summary className="cursor-pointer text-warning">
        {t('inspection')} · {catalog.issues.length}
      </summary>
      {catalog.issues.map((issue) => (
        <p key={issue.scope + issue.path} className="m-0 mt-1 break-all">
          {t(`origin.${issue.scope}`)} · {issue.path.split('/').at(-1)} ·{' '}
          {t(`issue.${issue.reason}`)}
        </p>
      ))}
    </details>
  );
}

export function BookOrigin({ file }: { file: PlaybookFile }) {
  const t = useTranslations('Playbooks');
  const missing = [...file.missing.checkIds, ...file.missing.skills.map((ref) => ref.entry)];
  return (
    <span
      className="block break-words text-caption text-muted-foreground"
      style={{ fontVariationSettings: fontWeights.normal }}
    >
      {t(`origin.${file.target.scope}`)} ·{' '}
      {t('version', { n: file.version.revision, hash: file.snapshot.hash.slice(0, 8) })}
      {!file.trusted ? ` · ${t('needsReview')}` : null}
      {missing.length ? (
        <span className="block break-all text-warning">
          {t('missingRefs', { names: missing.join(', ') })}
        </span>
      ) : null}
    </span>
  );
}

export function SharedBookText({ file }: { file: PlaybookFile }) {
  const t = useTranslations('Playbooks');
  return (
    <div className="grid min-w-0 gap-2">
      <p className="m-0 break-all text-caption">{file.path}</p>
      <pre className="m-0 max-h-[40dvh] overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border p-3 font-mono text-caption">
        {file.text}
      </pre>
      <span className="break-all text-caption text-muted-foreground">
        SHA-256 · {file.version.fileHash}
      </span>
      <p className="m-0 text-caption text-muted-foreground">{t('reviewScope')}</p>
    </div>
  );
}

export function useBookTrust(
  projectId: string,
  sessionId: string | undefined,
  onChange: () => void,
) {
  const { transport } = useServices();
  const [posting, setPosting] = useState(false);
  const [failure, setFailure] = useState(false);
  const [request, setRequest] = useState<{ id: string; key: string } | null>(null);
  const change = async (file: PlaybookFile) => {
    if (posting || !transport.trustPlaybook) return false;
    const key = `${file.target.key}/${file.snapshot.id}/${file.version.revision}/${file.decisionRevision}`;
    const id = request?.key === key ? request.id : `review_${crypto.randomUUID()}`;
    setRequest({ key, id });
    setPosting(true);
    setFailure(false);
    try {
      await transport.trustPlaybook(projectId, {
        ...(sessionId ? { sessionId } : {}),
        target: file.target,
        id: file.snapshot.id,
        expected: file.version,
        decisionRevision: file.decisionRevision,
        trusted: !file.trusted,
        commandId: id,
      });
      const current = await transport.playbookCatalog?.(projectId, sessionId);
      const confirmed = current?.files.find(
        (item) => item.snapshot.id === file.snapshot.id && item.target.key === file.target.key,
      );
      if (
        !confirmed ||
        confirmed.version.fileHash !== file.version.fileHash ||
        confirmed.version.revision !== file.version.revision ||
        confirmed.decisionRevision !== file.decisionRevision + 1 ||
        confirmed.trusted === file.trusted
      )
        throw Error();
      setRequest(null);
      onChange();
      return true;
    } catch {
      setFailure(true);
      onChange();
      return false;
    } finally {
      setPosting(false);
    }
  };
  return { posting, failure, change };
}

export function ReviewBook({
  file,
  projectId,
  sessionId,
  refresh,
  onClose,
}: {
  file: PlaybookFile;
  projectId: string;
  sessionId?: string | undefined;
  refresh: () => void;
  onClose: () => void;
}) {
  const t = useTranslations('Playbooks');
  const trust = useBookTrust(projectId, sessionId, refresh);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !trust.posting) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t('reviewBook', { name: file.snapshot.content.name })}</DialogTitle>
          <DialogDescription>
            <BookOrigin file={file} />
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <SharedBookText file={file} />
          {trust.failure ? (
            <p role="alert" className="text-danger">
              {t('stale')}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="secondary" disabled={trust.posting} onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={trust.posting || trust.failure}
            onClick={async () => {
              if (await trust.change(file)) onClose();
            }}
          >
            {t(file.trusted ? 'revokeBook' : 'trustBook')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
