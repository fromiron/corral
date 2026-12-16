import type { GitHubDetailQuery, GitHubWorkDetail } from '@corral/contracts';
import { Badge, Button } from '@corral/react/components';
import { CircleDot, ExternalLink, GitPullRequest, MessageSquare } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useReading } from '../../workbench/reading.ts';
import { readComposerDraft } from '../../workbench/sessionDraft.ts';

export type RelatedItem = GitHubWorkDetail['links'][number];

export function addressOf(item: Pick<RelatedItem, 'repository' | 'kind' | 'number'>) {
  return (
    'https://github.com/' +
    item.repository +
    (item.kind === 'pull_request' ? '/pull/' : '/issues/') +
    item.number
  );
}

type Session = GitHubWorkDetail['sessions'][number] & { draft?: boolean };

export function RelatedWork({
  projectId,
  args,
  detail,
  disabled,
  inspect,
}: {
  projectId: string;
  args: GitHubDetailQuery;
  detail: GitHubWorkDetail;
  disabled: boolean;
  inspect: (item: RelatedItem) => void;
}) {
  const t = useTranslations('GitHubWork');
  const { repository } = useServices();
  const { links, moreLinks, pull } = detail;
  const ref = detail.attachment.provenance;
  const head = ref?.kind === 'pull_request' ? ref.headSha : null;
  const drafts = useReading(JSON.stringify([projectId, args]), '', async () => {
    const titles = await repository.listSessionTitles(projectId);
    return titles.filter(
      (s) =>
        !s.archivedAt &&
        readComposerDraft(s.sessionId).attachments?.some(
          ({ provenance }) =>
            provenance?.kind === args.kind &&
            provenance.number === args.number &&
            provenance.repository.toLowerCase() === args.repository.toLowerCase(),
        ),
    );
  });
  const sessions = new Map<string, Session>(detail.sessions.map((s) => [s.sessionId, s]));
  for (const s of drafts.value ?? [])
    sessions.set(s.sessionId, { ...(sessions.get(s.sessionId) ?? s), draft: true });
  return (
    <>
      {pull && head ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption">
          <span className="text-muted-foreground">GitHub · {t(pull.state)}</span>
          <code title={head}>{head.slice(0, 8)}</code>
          <Badge
            variant="dot"
            size="compact"
            color={
              pull.checks === 'passed'
                ? 'green'
                : pull.checks === 'failed'
                  ? 'red'
                  : pull.checks === 'pending'
                    ? 'amber'
                    : 'gray'
            }
          >
            {t(pull.checks ?? 'none')}
          </Badge>
        </div>
      ) : null}
      {sessions.size ? (
        <section className="grid min-w-0 gap-1">
          <h3 className="text-caption text-muted-foreground">{t('related')}</h3>
          {[...sessions.values()].map((s) => (
            <Button
              key={s.sessionId}
              variant="ghost"
              className="h-auto min-w-0 justify-start py-2"
              disabled={disabled}
              render={
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId: s.sessionId }}
                  search={
                    args.kind === 'pull_request'
                      ? { panel: 'pr', repository: args.repository.toLowerCase(), pr: args.number }
                      : {}
                  }
                />
              }
            >
              <MessageSquare />
              <span className="grid min-w-0 gap-0.5 text-left">
                {s.draft ? <span className="text-caption text-emphasis">{t('unsent')}</span> : null}
                <span className="truncate">{s.title}</span>
                {s.reviewHead ? (
                  <span className="whitespace-normal text-caption text-muted-foreground">
                    {t(s.reviewHead === head ? 'reviewCopy' : 'previousCopy', {
                      sha: s.reviewHead.slice(0, 8),
                    })}
                  </span>
                ) : null}
              </span>
            </Button>
          ))}
        </section>
      ) : null}
      {links.length || moreLinks ? (
        <section className="grid min-w-0 gap-1">
          <h3 className="text-caption text-muted-foreground">
            {t(pull ? 'linkedIssues' : 'linkedPulls')}
          </h3>
          {links.map((link) => {
            const same = link.repository.toLowerCase() === args.repository.toLowerCase();
            const Icon = link.kind === 'issue' ? CircleDot : GitPullRequest;
            const content = (
              <>
                <Icon />
                <span className="min-w-0 truncate text-left">
                  {!same ? link.repository + ' ' : ''}#{link.number} {link.title}
                </span>
                <span className="ml-auto text-caption text-muted-foreground">{t(link.state)}</span>
                {!same ? <ExternalLink /> : null}
              </>
            );
            const props = {
              disabled,
              variant: 'ghost' as const,
              className: 'h-auto min-w-0 justify-start py-2',
            };
            return same ? (
              <Button key={addressOf(link)} {...props} onClick={() => inspect(link)}>
                {content}
              </Button>
            ) : (
              <Button
                key={addressOf(link)}
                {...props}
                render={<a href={addressOf(link)} target="_blank" rel="noreferrer" />}
              >
                {content}
              </Button>
            );
          })}
          {moreLinks ? (
            <p className="text-caption text-muted-foreground">{t('moreLinks')}</p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}
