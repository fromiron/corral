import type { TextAttachmentProvenance } from '@corral/contracts';
import { Badge, SizeScope } from '@corral/react/components';
import { useFormatter, useTranslations } from 'use-intl';
import { isTruncated, pinIcon, usePinPoint } from '../context/ContextAttachments.tsx';
import type { AttachedReference, AttachedState } from './attachedReferences.ts';

const KIND_LABEL = {
  thread: 'threadSource',
  pull_request: 'pullRequestSource',
  issue: 'issueSource',
  code: 'savedCode',
  terminal: 'terminalSource',
  hunk: 'hunkSource',
  check: 'checkSource',
  reply: 'replySource',
  meeting_answer: 'meetingAnswerSource',
  preview: 'previewSource',
} as const satisfies Record<Exclude<TextAttachmentProvenance['kind'], 'page'>, string>;

const STATE_COLOR = {
  injected: 'green',
  not_found: 'amber',
  unconfirmed: 'gray',
} as const satisfies Record<AttachedState['kind'], string>;

export function AttachedReferences({ items }: { items: AttachedReference[] }) {
  const t = useTranslations('Widgets');
  const tc = useTranslations('Context');
  const tb = useTranslations('Browser');
  const format = useFormatter();
  const pinPoint = usePinPoint();
  return (
    <section aria-label={t('attached.title')} className="flex flex-col gap-2">
      <p className="text-caption text-muted-foreground">{t('attached.title')}</p>
      <SizeScope size="compact">
        <ul className="flex flex-col gap-1.5">
          {items.map((item) => {
            const source =
              pinPoint(item.source ?? undefined) ??
              (item.source
                ? item.source.kind === 'page'
                  ? tb('noteSource')
                  : tc(KIND_LABEL[item.source.kind])
                : t('attached.plain'));
            const KindIcon = pinIcon(item.source);
            return (
              <li
                key={item.sha256}
                data-testid="attached-reference"
                data-state={item.state.kind}
                className="flex min-w-0 flex-col gap-0.5 text-caption"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {KindIcon ? (
                    <KindIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate" title={item.name}>
                    {item.name}
                  </span>
                  {isTruncated(item.source) ? (
                    <Badge color="amber" className="shrink-0">
                      {tc('truncated')}
                    </Badge>
                  ) : null}
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {format.number(item.bytes)} B
                  </span>
                  <Badge
                    variant="dot"
                    color={STATE_COLOR[item.state.kind]}
                    className="shrink-0"
                    {...(item.state.kind === 'not_found'
                      ? { title: t('attached.not_foundHint') }
                      : {})}
                  >
                    {item.state.kind === 'injected'
                      ? t('attached.injected', {
                          time: format.dateTime(new Date(item.state.recordedAt), {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          }),
                        })
                      : t(`attached.${item.state.kind}`)}
                  </Badge>
                </span>
                <span className="truncate text-micro text-muted-foreground" title={source}>
                  {source}
                </span>
              </li>
            );
          })}
        </ul>
      </SizeScope>
    </section>
  );
}
