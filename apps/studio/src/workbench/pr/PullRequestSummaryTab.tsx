import { type FileDocument, type PullRequestDetail, ResourcePath } from '@corral/contracts';
import { locatePrBlock, type WorkSession } from '@corral/core';
import { Badge, Button, fontWeights, SafeMarkdown, TextAction } from '@corral/react/components';
import { type ReactNode, useCallback, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import type { Comparison } from './comparison.ts';
import { ReviewState, TruncationNotice } from './PullRequestMetadata.tsx';

export interface ProseProps {
  detail: PullRequestDetail;
  session: WorkSession;
  context: Comparison;
  onDocument(doc: FileDocument): void;
}
export function PullRequestProse({
  text,
  detail,
  session,
  context,
  onDocument,
}: ProseProps & { text: string }) {
  const { workspaces } = useServices();
  const t = useTranslations('PrPanel');
  const [failed, setFailed] = useState(false);
  const relativeLink = useCallback(
    (href: string, children: ReactNode) => {
      const path = href.replace(/^\.\//, '');
      const remote = detail.comparison.remote;
      if (
        !workspaces ||
        !context.matched ||
        !remote ||
        /[%:?#]/.test(path) ||
        !ResourcePath.safeParse(path).success
      )
        return <span>{children}</span>;
      const open = async (button: HTMLButtonElement) => {
        setFailed(false);
        try {
          const id = session.sessionId;
          const [doc, source, copy] = await Promise.all([
            workspaces.readDocument(id, path),
            workspaces.fileVersions(id, remote.baseTree, remote.headTree, path),
            workspaces.worktree(id),
          ]);
          if (!button.isConnected) return;
          if (
            copy &&
            !copy.missing &&
            !copy.removedAt &&
            doc.target.sessionId === id &&
            doc.target.projectId === session.projectId &&
            doc.target.bindingId === copy.bindingId &&
            doc.target.copyGeneration === copy.copyGeneration &&
            (!context.identity || context.identity.copyGeneration === copy.copyGeneration) &&
            doc.path === path &&
            source.path === path &&
            doc.content.kind === 'text' &&
            source.after.kind === 'text' &&
            source.after.text === doc.content.text
          ) {
            onDocument(doc);
            return;
          }
        } catch {}
        setFailed(true);
      };
      return (
        <TextAction
          size="inherit"
          className="text-emphasis underline hover:text-emphasis"
          onClick={(event) => void open(event.currentTarget)}
        >
          {children}
        </TextAction>
      );
    },
    [detail, session, context, onDocument, workspaces],
  );
  return (
    <>
      <SafeMarkdown proseOnly text={text} relativeLink={relativeLink} />
      {failed ? (
        <p role="alert" className="text-caption text-warning">
          {t('fileUnavailable')}
        </p>
      ) : null}
    </>
  );
}
export function PullRequestSummaryTab(props: ProseProps & { onBrief: () => void }) {
  const { detail, onBrief } = props;
  const t = useTranslations('PrPanel');
  const { body, reviewers, labels } = detail;
  const block = locatePrBlock(body);
  return (
    <div className="flex min-w-0 flex-col gap-3 p-3 text-caption [overflow-wrap:anywhere]">
      {reviewers.length ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-muted-foreground">{t('reviewers')}</span>
          {reviewers.map(({ name, state }) => (
            <span key={name} className="inline-flex max-w-full flex-wrap items-baseline gap-x-1">
              <span style={{ fontVariationSettings: fontWeights.semibold }}>{name}</span>
              <span className="text-muted-foreground">
                <ReviewState state={state} />
              </span>
            </span>
          ))}
        </div>
      ) : null}
      {labels.length ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground">{t('labels')}</span>
          {labels.map((label) => (
            <Badge key={label} className="h-auto min-h-5 max-w-full whitespace-normal py-1">
              {label}
            </Badge>
          ))}
        </div>
      ) : null}
      {detail.truncated ? <TruncationNotice reason={detail.reason} /> : null}
      {block.kind === 'one' ? (
        <>
          <PullRequestProse {...props} text={body.slice(0, block.start)} />
          <section className="rounded-xl border border-border bg-surface-3 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <strong>Corral</strong>
              <Button variant="tertiary" onClick={onBrief}>
                {t('jump')}
              </Button>
            </div>
            <PullRequestProse
              {...props}
              text={block.block.slice(block.block.indexOf('\n') + 1, block.block.lastIndexOf('\n'))}
            />
          </section>
          <PullRequestProse {...props} text={body.slice(block.end)} />
        </>
      ) : (
        <PullRequestProse {...props} text={body} />
      )}
    </div>
  );
}
