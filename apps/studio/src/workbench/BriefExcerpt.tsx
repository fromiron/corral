import type { BriefLine, BriefExcerpt as Excerpt } from '@corral/client';
import { Button, cn, fontWeights } from '@corral/react/components';
import { diffLines } from '@corral/react/diff';
import { FileDiff, Minus, Plus } from '@corral/react/icons';
import type { ReactElement } from 'react';
import { useTranslations } from 'use-intl';

export type BriefFileLink = (
  path: string,
  source?: { line: number; side: 'base' | 'head' },
) => ReactElement;

const semibold = { fontVariationSettings: fontWeights.semibold };

function Highlight({
  before,
  text,
  opposite,
}: {
  before: boolean;
  text: string;
  opposite?: string | undefined;
}) {
  if (!opposite || text === opposite || !text || text.includes('\n') || opposite.includes('\n'))
    return text;
  const words = (line: string) => line.match(/[\p{L}\p{N}\p{M}_]+|\s+|./gu)?.join('\n') ?? '';
  const diff = before
    ? diffLines(words(text), words(opposite))
    : diffLines(words(opposite), words(text));
  const parts: { changed: boolean; text: string; start: number }[] = [];
  let start = 0;
  for (const part of diff) {
    if (part.kind === (before ? 'added' : 'removed')) continue;
    const changed = part.kind !== 'same';
    const last = parts.at(-1);
    if (last?.changed === changed) last.text += part.text;
    else parts.push({ changed, text: part.text, start });
    start += part.text.length;
  }
  return parts.map((part) =>
    part.changed ? (
      <mark
        key={part.start}
        className={cn(
          'rounded-xs text-inherit forced-colors:outline',
          before ? 'bg-destructive/15' : 'bg-success/15',
        )}
        style={semibold}
      >
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}

function ExcerptSide({
  side,
  lines,
  other,
}: {
  side: 'before' | 'after';
  lines: BriefLine[];
  other: BriefLine[];
}) {
  const t = useTranslations('BriefChange');
  const before = side === 'before';
  const Icon = before ? Minus : Plus;
  return (
    <div className={cn('min-w-0 p-3', before ? 'bg-destructive/5' : 'bg-success/5')}>
      <dt className="flex items-center gap-1 text-caption" style={semibold}>
        <Icon
          aria-hidden
          className={cn('size-3.5', before ? 'text-destructive' : 'text-success')}
        />
        {t(side)}
        {lines[0] ? (
          <span className="ms-auto text-micro text-muted-foreground tabular-nums">
            {t('line', { line: lines[0].line })}
          </span>
        ) : null}
      </dt>
      <dd className="m-0 mt-2 min-w-0">
        {lines.length ? (
          <code
            dir="auto"
            className="block text-body whitespace-pre-wrap wrap-anywhere [tab-size:2]"
          >
            {lines.map(({ text, line }, index) => (
              <span className="block" key={line}>
                {text.length ? (
                  <Highlight
                    before={before}
                    text={text}
                    opposite={lines.length === other.length ? other[index]?.text : undefined}
                  />
                ) : (
                  <span className="text-muted-foreground">{t('blank')}</span>
                )}
              </span>
            ))}
          </code>
        ) : (
          <span className="text-caption text-muted-foreground">
            {t(before ? 'emptyBefore' : 'emptyAfter')}
          </span>
        )}
      </dd>
    </div>
  );
}

export function BriefExcerpt({
  excerpt,
  fileLink,
  inDialog = false,
}: {
  excerpt: Excerpt;
  fileLink?: BriefFileLink | undefined;
  inDialog?: boolean;
}) {
  const t = useTranslations('BriefChange');
  const { path, before, after, partial } = excerpt;
  const first = after[0] ?? before[0];
  return (
    <figure className="@container/excerpt m-0 min-w-0 overflow-hidden rounded-xl border border-border">
      {!inDialog || partial || fileLink ? (
        <figcaption className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-caption">
          {!inDialog ? (
            <>
              <FileDiff aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <code dir="auto" className="min-w-0 flex-1 wrap-anywhere">
                {path}
              </code>
            </>
          ) : null}
          {partial ? (
            <span className="text-micro text-muted-foreground">{t('excerpt')}</span>
          ) : null}
          {fileLink ? (
            <Button
              variant="ghost"
              render={fileLink(
                path,
                first && { line: first.line, side: after.length ? 'head' : 'base' },
              )}
            >
              {t('code')}
            </Button>
          ) : null}
        </figcaption>
      ) : null}
      <dl className="m-0 grid min-w-0 divide-y divide-border-subtle border-t border-border-subtle @min-[32rem]/excerpt:grid-cols-2 @min-[32rem]/excerpt:divide-x @min-[32rem]/excerpt:divide-y-0">
        <ExcerptSide side="before" lines={before} other={after} />
        <ExcerptSide side="after" lines={after} other={before} />
      </dl>
    </figure>
  );
}
