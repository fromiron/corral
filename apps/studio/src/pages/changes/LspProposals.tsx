import type { WorkspacesApi } from '@corral/client';
import type { LspProposal, LspProposalSummary } from '@corral/contracts';
import {
  BusyStatus,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  fontWeights,
  Select,
} from '@corral/react/components';
import { FileCode, RefreshCw } from '@corral/react/icons';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { EvidenceRow } from './EvidenceRow.tsx';

export function LspProposals({
  api,
  sessionId,
  version,
  onApplied,
  renderFile,
}: {
  api: Pick<
    WorkspacesApi,
    'lspProposals' | 'lspProposal' | 'applyLspProposal' | 'dismissLspProposal'
  >;
  sessionId: string;
  version: number;
  onApplied(): void;
  renderFile(proposal: LspProposal, file: LspProposal['files'][number]): ReactNode;
}) {
  const t = useTranslations('LspProposals');
  const te = useTranslations('ReviewEvidence');
  const [items, setItems] = useState<LspProposalSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null),
    [detail, setDetail] = useState<LspProposal | null>(null),
    [path, setPath] = useState('');
  const [acting, setActing] = useState<'apply' | 'dismiss' | null>(null),
    [error, setError] = useState(''),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    void version;
    void refresh;
    let active = true;
    void api.lspProposals(sessionId).then(
      (items) => {
        if (active) setItems(items);
      },
      () => {
        if (active) setError(t('loadFailed'));
      },
    );
    return () => {
      active = false;
    };
  }, [api, sessionId, version, refresh, t]);
  useEffect(() => {
    setDetail(null);
    setError('');
    setPath('');
    if (!selected) return;
    let active = true;
    void api.lspProposal(sessionId, selected).then(
      (proposal) => {
        if (active) {
          setDetail(proposal);
          setPath(proposal.files[0]?.path ?? '');
        }
      },
      () => {
        if (active) setError(t('loadFailed'));
      },
    );
    return () => {
      active = false;
    };
  }, [api, sessionId, selected, t]);
  async function act(action: 'apply' | 'dismiss') {
    if (!detail) return;
    setActing(action);
    setError('');
    try {
      const updated = await (action === 'apply'
        ? api.applyLspProposal(sessionId, detail.proposalId, detail.hash)
        : api.dismissLspProposal(sessionId, detail.proposalId, detail.hash));
      setDetail(updated);
      setRefresh((current) => current + 1);
      if (action === 'apply') onApplied();
    } catch (error) {
      setError(error instanceof Error ? error.message : t('loadFailed'));
    } finally {
      setActing(null);
    }
  }
  const busy = acting !== null;
  const file = detail?.files.find((file) => file.path === path);
  if (items.length === 0 && !error && selected === null) return null;
  const waiting = items.filter((item) => item.state === 'pending').length;
  return (
    <EvidenceRow
      name="proposals"
      icon={<FileCode />}
      title={t('heading')}
      tone={error && !selected ? 'fail' : waiting ? 'warn' : 'quiet'}
      result={
        error && !selected
          ? t('loadFailed')
          : te(waiting ? 'proposalsWaiting' : 'proposalsDone', { count: waiting || items.length })
      }
    >
      <section className="flex flex-col gap-2" aria-label={t('heading')}>
        {items.map((item) => (
          <div
            key={item.proposalId}
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
          >
            <Button
              size="row"
              variant="tertiary"
              className="max-w-full"
              onClick={() => setSelected(item.proposalId)}
            >
              {t('review', { title: item.title })}
            </Button>
            <span className="text-caption text-muted-foreground">
              {t(`states.${item.state}`)} · {t('files', { count: item.files.length })}
            </span>
          </div>
        ))}
        <Button
          variant="ghost"
          className="self-start"
          onClick={() => setRefresh((current) => current + 1)}
        >
          <RefreshCw aria-hidden />
          {t('refresh')}
        </Button>
      </section>
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setSelected(null);
        }}
      >
        <DialogContent className="w-[min(95vw,1000px)] max-w-[1000px] gap-3 overflow-auto p-5">
          <DialogTitle>{detail?.title ?? t('heading')}</DialogTitle>
          <DialogDescription>{t('applyHint')}</DialogDescription>
          {error ? (
            <p role="alert" className="text-body text-destructive">
              {error}
            </p>
          ) : null}
          {!detail && !error ? <p role="status">{t('loading')}</p> : null}
          {detail ? (
            <>
              <p
                role="status"
                className="text-subtitle"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t(`states.${detail.state}`)}
              </p>
              <p className="text-caption text-muted-foreground">
                {t('source', { server: detail.serverId, revision: detail.configRevision })} ·{' '}
                <span className="font-mono" title={detail.hash}>
                  {detail.hash.slice(0, 12)}
                </span>
              </p>
              <div className="flex flex-col gap-1 text-body">
                <span aria-hidden="true">{t('file')}</span>
                <Select
                  label={t('file')}
                  disabled={busy}
                  value={path}
                  onValueChange={setPath}
                  options={detail.files.map((file) => ({
                    value: file.path,
                    label: `${file.path} · ${t(
                      `outcomes.${detail.outcomes.find((outcome) => outcome.path === file.path)?.state ?? 'pending'}`,
                    )}`,
                  }))}
                />
              </div>
              {file ? renderFile(detail, file) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  loading={acting === 'apply'}
                  disabled={busy || detail.state !== 'pending'}
                  onClick={() => void act('apply')}
                >
                  {t('apply', { count: detail.files.length })}
                </Button>
                <Button
                  variant="ghost"
                  loading={acting === 'dismiss'}
                  disabled={busy || detail.state !== 'pending'}
                  onClick={() => void act('dismiss')}
                >
                  {t('dismiss')}
                </Button>
                <BusyStatus busy={acting === 'apply'}>{t('applying')}</BusyStatus>
              </div>
              {detail.state === 'partial' || detail.state === 'failed' ? (
                <p className="text-body text-warning">{t('partialHint')}</p>
              ) : null}
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </EvidenceRow>
  );
}
