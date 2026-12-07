import type { TextAttachmentProvenance } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { usePinPoint } from '../context/ContextAttachments.tsx';
import type { AttachedReference } from './attachedReferences.ts';

const KIND_LABEL = {
  thread: 'threadSource',
  pull_request: 'pullRequestSource',
  code: 'savedCode',
  terminal: 'terminalSource',
  hunk: 'hunkSource',
  check: 'checkSource',
  reply: 'replySource',
  preview: 'previewSource',
} as const satisfies Record<Exclude<TextAttachmentProvenance['kind'], 'page'>, string>;

export function AttachedReferences({ items }: { items: AttachedReference[] }) {
  const t = useTranslations('Widgets');
  const tc = useTranslations('Context');
  const tb = useTranslations('Browser');
  const pinPoint = usePinPoint();
  return (
    <section aria-label={t('attached.title')} className="flex flex-col gap-2">
      <p className="text-caption text-muted-foreground">{t('attached.title')}</p>
      <ul className="flex flex-col gap-1.5">
        {items.map((item) => (
          <li
            key={item.sha256}
            data-testid="attached-reference"
            className="flex min-w-0 flex-col gap-0.5 text-caption"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate" title={item.name}>
                {item.name}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{item.bytes} B</span>
            </span>
            <span className="truncate text-micro text-muted-foreground">
              {pinPoint(item.source ?? undefined) ??
                (item.source
                  ? item.source.kind === 'page'
                    ? tb('noteSource')
                    : tc(KIND_LABEL[item.source.kind])
                  : t('attached.plain'))}
            </span>
            <span
              data-state={item.state.kind}
              className={`text-micro ${item.state.kind === 'injected' ? 'text-foreground' : 'text-muted-foreground'}`}
            >
              {item.state.kind === 'injected'
                ? t('attached.injected', {
                    time: new Date(item.state.recordedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    }),
                  })
                : t(`attached.${item.state.kind}`)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
