import { SESSION_TITLE_MAX, type TextAttachment } from '@corral/contracts';
import { useFailureText } from '@corral/react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Select,
} from '@corral/react/components';
import { ArrowLeft, ExternalLink, GitPullRequest } from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectName, projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { prReviewFailure } from '../../workbench/prReview.ts';
import { useReading } from '../../workbench/reading.ts';
import {
  hasComposerDraftHistory,
  readComposerDraft,
  writeComposerDraft,
} from '../../workbench/sessionDraft.ts';
import { serverResult } from '../../workbench/workspaceReading.ts';
import { addressOf, type RelatedItem, RelatedWork } from './RelatedWork.tsx';
import type { Row } from './views.ts';

function prepareDraft(id: string, attachment: TextAttachment) {
  if (hasComposerDraftHistory(id)) return false;
  writeComposerDraft(id, {
    text: '',
    intent: null,
    target: null,
    targetLabel: null,
    references: [],
    attachments: [attachment],
  });
  return readComposerDraft(id).attachments?.[0]?.sha256 === attachment.sha256;
}

interface Props {
  row: Row;
  viewer: string | null;
  close: () => void;
  origin: HTMLElement;
}

export function GitHubDetail(props: Props) {
  const { source, item } = props.row;
  const [projectId, choose] = useState(
    source.projects.length === 1 ? (source.projects[0]?.projectId ?? '') : '',
  );
  const [selected, select] = useState<RelatedItem | null>(null);
  const inspect = (link: RelatedItem | null) => select(link?.number === item.number ? null : link);
  return (
    <ItemDialog
      {...props}
      key={selected ? addressOf(selected) : 'list'}
      projectId={projectId}
      choose={choose}
      selected={selected}
      inspect={inspect}
    />
  );
}

function ItemDialog({
  row: { source, item: root },
  viewer,
  close,
  origin,
  projectId,
  choose,
  selected,
  inspect,
}: Props & {
  projectId: string;
  choose: (id: string) => void;
  selected: RelatedItem | null;
  inspect: (item: RelatedItem | null) => void;
}) {
  const item = selected ?? root;
  const { repository, automation } = useServices();
  const t = useTranslations('GitHubWork');
  const tp = useTranslations('Projects');
  const palette = useTranslations('CommandPalette');
  const failureText = useFailureText();
  const navigate = useNavigate();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState('');
  const [commandId] = useState(() => `review_${crypto.randomUUID().replaceAll('-', '')}`);
  const active = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const args = {
    repository: source.repository,
    number: item.number,
    kind: selected?.kind ?? (root.pull ? ('pull_request' as const) : ('issue' as const)),
    ...(viewer ? { expectedViewer: viewer } : {}),
  };
  const read = useReading(JSON.stringify([projectId, args]), '', () =>
    projectId ? serverResult(automation?.githubItem(projectId, args)) : Promise.resolve(null),
  );
  const detail = read.state === 'ready' ? read.value : null;
  const provenance = detail?.attachment.provenance;
  const changed =
    !selected &&
    (provenance?.kind === 'issue'
      ? Date.parse(provenance.updatedAt) !== Date.parse(root.updatedAt)
      : provenance?.kind === 'pull_request' && provenance.headSha !== root.pull?.headRefOid);
  const open = async (review: boolean) => {
    if (!automation || !projectId || !detail || sending.current) return;
    sending.current = true;
    setSaving(true);
    setError('');
    try {
      if (review) {
        const { session } = await automation.createPrReviewSession(projectId, {
          commandId,
          number: item.number,
          expectedRepository: source.repository,
        });
        if (active.current)
          await navigate({
            to: '/sessions/$sessionId',
            params: { sessionId: session.sessionId },
            search: {
              panel: 'pr',
              repository: source.repository.toLowerCase(),
              pr: item.number,
              prView: 'brief',
            },
          });
        projectsChanged();
        return;
      }
      const current = await automation.prImages(projectId);
      if (!active.current) return;
      if (current.originRepository?.toLowerCase() !== source.repository.toLowerCase()) {
        setError(t('viewerChanged'));
        return;
      }
      const result = await repository.createSession({
        projectId,
        title: (source.repository + ' #' + item.number + ' · ' + item.title).slice(
          0,
          SESSION_TITLE_MAX,
        ),
        corralId: null,
      });
      if (!result.ok) {
        setError(t('createFailed'));
        return;
      }
      const sessionId = result.session.sessionId;
      const stored = prepareDraft(sessionId, detail.attachment);
      if (!active.current) {
        projectsChanged();
        return;
      }
      if (!stored) {
        setCreated(sessionId);
        setError(t('storageFailed'));
        return;
      }
      await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
      projectsChanged();
    } catch (failure) {
      setError(
        review ? prReviewFailure(failure, item.number, palette, failureText) : t('createFailed'),
      );
    } finally {
      sending.current = false;
      setSaving(false);
    }
  };
  const address = addressOf(args);
  const canReview = detail?.pull && !detail.pull.isFork && detail.pull.state === 'open';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending.current) {
          close();
          if (created) projectsChanged();
        }
      }}
    >
      <DialogContent
        ref={active}
        finalFocus={() => origin}
        size="lg"
        className="w-[min(94vw,680px)]"
      >
        <DialogHeader>
          {selected ? (
            <Button
              disabled={saving || !!created}
              variant="ghost"
              className="w-fit"
              size="compact"
              onClick={() => inspect(null)}
            >
              <ArrowLeft />
              {t('backTo', { number: root.number })}
            </Button>
          ) : null}
          <div className="truncate pr-8 text-caption text-muted-foreground">
            {source.repository} · #{item.number}
          </div>
          <DialogTitle className="break-words pr-7">{item.title}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid min-w-0 gap-3">
            {source.projects.length > 1 ? (
              <Select
                label={t('project')}
                value={projectId}
                placeholder={t('choose')}
                disabled={saving || !!created}
                onValueChange={(id) => {
                  choose(id);
                  setError('');
                }}
                options={source.projects.map((p) => ({
                  value: p.projectId,
                  label: projectName(p, tp('defaultName')),
                }))}
              />
            ) : null}
            {read.state === 'loading' ? <p role="status">{t('loading')}</p> : null}
            {read.state === 'failed' ? (
              <p role="alert" className="text-body text-destructive">
                {t('detailFailed')}
              </p>
            ) : null}
            {detail ? (
              <>
                <RelatedWork
                  projectId={projectId}
                  args={args}
                  detail={detail}
                  disabled={saving || !!created}
                  inspect={inspect}
                />
                {changed ? (
                  <p className="text-caption text-warning" role="status">
                    {t('changed')}
                  </p>
                ) : null}
                {detail.sections.length ? (
                  detail.sections.map(({ kind, start, end }) => (
                    <section
                      key={kind}
                      className="grid min-w-0 gap-1.5 border-t border-border pt-3"
                    >
                      <h3 className="text-caption text-muted-foreground">
                        {t(kind === 'comments' ? 'commentsTitle' : kind)}
                      </h3>
                      <div className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
                        {detail.attachment.text.slice(start, end)}
                      </div>
                    </section>
                  ))
                ) : (
                  <p className="text-body text-muted-foreground">{t('noBody')}</p>
                )}
                {detail.attachment.provenance &&
                'truncated' in detail.attachment.provenance &&
                detail.attachment.provenance.truncated ? (
                  <p className="text-caption text-muted-foreground">{t('truncated')}</p>
                ) : null}
                {detail.pull?.isFork ? (
                  <p className="text-caption text-muted-foreground">{t('fork')}</p>
                ) : null}
              </>
            ) : null}
            {error ? (
              <p role="alert" className="text-body text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter className="flex-wrap">
          <Button
            variant="ghost"
            size="compact"
            className="mr-auto"
            render={<a href={address} target="_blank" rel="noreferrer" />}
          >
            <ExternalLink />
            {t('openOriginal')}
          </Button>
          {created ? (
            <Button render={<Link to="/sessions/$sessionId" params={{ sessionId: created }} />}>
              {t('goToSession')}
            </Button>
          ) : (
            <>
              <Button
                disabled={!detail || saving}
                variant={canReview ? 'tertiary' : 'primary'}
                onClick={() => void open(false)}
              >
                {t('start')}
              </Button>
              {canReview ? (
                <Button disabled={!detail || saving} onClick={() => void open(true)}>
                  <GitPullRequest />
                  {t('review')}
                </Button>
              ) : null}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
