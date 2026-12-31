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

function distinctText(before: string, after: string) {
  const from = before.trim().replace(/\s+/gu, ' ');
  const to = after.trim().replace(/\s+/gu, ' ');
  return !!from && !!to && from !== to;
}

function literalChange({ before, after, partial }: Excerpt) {
  if (partial || before.length !== 1 || after.length !== 1) return null;
  const literal =
    /^(?<prefix>.+?[:=]\s*)(?<value>-?(?:0|[1-9]\d*)(?:\.\d+)?|true|false|'[^'\\]{1,80}'|"[^"\\]{1,80}")(?<end>[,;]?\s*)$/u;
  const old = before[0]?.text.match(literal)?.groups;
  const next = after[0]?.text.match(literal)?.groups;
  if (!old?.prefix || !next || old.prefix !== next.prefix || old.end !== next.end) return null;
  const key =
    /^\s*(?:(?:export\s+)?(?:const|let|var)\s+)?([a-zA-Z_$][\w$.]*|"[\w.-]+")\s*[:=]\s*$/u.exec(
      old.prefix,
    )?.[1];
  const quoted = (value = '') => /^['"]/.test(value);
  const text = quoted(old.value);
  if (text !== quoted(next.value)) return null;
  if (!key && !(text && /^[^;=\r\n]+\.[\w$]+\s*=\s*$/u.test(old.prefix))) return null;
  const shown = (value = '') => value.replace(/^(['"])(.*)\1$/u, '$2');
  const from = shown(old.value);
  const to = shown(next.value);
  if (!distinctText(from, to)) return null;
  return { key, before: from, after: to, text };
}

function sourceLabels({ path, before, after, partial }: Excerpt) {
  if (
    partial ||
    !/\.(?:html?|[jt]sx|vue|svelte|astro)$/i.test(path) ||
    before.length !== after.length
  )
    return null;
  const read = (lines: BriefLine[]) => {
    const labels: string[] = [];
    const layout = lines
      .map(({ text }) =>
        text
          .trim()
          .replace(
            /<(span|label|button|strong|b|em|small|p|h[1-6]|li|td|th)>([^<>{}&]{1,80})<\/\1>/gu,
            (_, tag: string, label: string) => {
              labels.push(label);
              return tag === 'b' ? '<strong>' : `<${tag}>`;
            },
          ),
      )
      .join('\n');
    return { labels, layout };
  };
  const from = read(before);
  const to = read(after);
  if (
    from.layout !== to.layout ||
    from.labels.length !== to.labels.length ||
    !/^(?:<\/?(?:html|body|main|section|article|div|header|footer|span|label|button|strong|em|small|p|h[1-6]|li|ul|ol|td|th|tr)>|\s)+$/u.test(
      from.layout,
    )
  )
    return null;
  const old = from.labels.filter((label, i) => label !== to.labels[i]);
  const next = to.labels.filter((label, i) => label !== from.labels[i]);
  if (
    !old.length ||
    old.length > 3 ||
    old.some((label, i) => !distinctText(label, next[i] ?? '') || next.includes(label))
  )
    return null;
  return { before: old.join('\n'), after: next.join('\n') };
}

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
  const wordLength = { same: 0, removed: 0, added: 0 };
  for (const part of diff) {
    if (/[\p{L}\p{N}]/u.test(part.text)) wordLength[part.kind] += part.text.length;
  }
  if (!wordLength.same || wordLength.same < Math.max(wordLength.removed, wordLength.added))
    return text;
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
          'rounded-xs text-inherit forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:outline',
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
  const literal = inDialog ? null : literalChange(excerpt);
  const change = literal ?? (inDialog ? null : sourceLabels(excerpt));
  const code = (
    <dl className="m-0 grid min-w-0 divide-y divide-border-subtle border-t border-border-subtle @min-[32rem]/excerpt:grid-cols-2 @min-[32rem]/excerpt:divide-x @min-[32rem]/excerpt:divide-y-0">
      <ExcerptSide side="before" lines={before} other={after} />
      <ExcerptSide side="after" lines={after} other={before} />
    </dl>
  );
  return (
    <figure className="@container/excerpt m-0 min-w-0 overflow-hidden rounded-xl border border-border">
      {!inDialog || partial || fileLink ? (
        <figcaption className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-caption">
          {!inDialog ? (
            <>
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <FileDiff aria-hidden className="size-3.5 shrink-0" />
                {t('git')}
              </span>
              <code dir="auto" className="min-w-0 flex-1 wrap-anywhere">
                {path}
                {change && first ? ':' + first.line : ''}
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
      {change ? (
        <>
          <div
            className={cn(
              'border-t border-border-subtle px-3 pt-3 text-body wrap-anywhere',
              literal?.key && 'font-mono',
            )}
            style={semibold}
          >
            {literal?.key ?? t('sourceText')}
          </div>
          <dl className="m-0 grid grid-cols-2 gap-2 p-3 pt-2">
            {(['before', 'after'] as const).map((side) => (
              <div
                key={side}
                className={cn(
                  'min-w-0 rounded-lg px-3 py-2',
                  side === 'after' ? 'bg-success/10' : 'bg-muted',
                )}
              >
                <dt className="text-caption text-muted-foreground">{t(side)}</dt>
                <dd
                  dir="auto"
                  className={cn(
                    'm-0 tabular-nums whitespace-pre-line wrap-anywhere',
                    literal && !literal.text ? 'font-mono text-title' : 'text-body',
                  )}
                  style={semibold}
                >
                  {change[side]}
                </dd>
              </div>
            ))}
          </dl>
          <details className="border-t border-border-subtle">
            <summary className="cursor-pointer px-3 py-2 text-caption">
              {t(fileLink ? 'sourcePair' : 'code')}
            </summary>
            {code}
          </details>
        </>
      ) : (
        code
      )}
    </figure>
  );
}
