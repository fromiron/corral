import type {
  BriefChapter,
  BriefPart,
  BriefPresentation,
  BriefScreenGap,
  BriefValueRow,
} from '@corral/client';
import type { VisualCapturePair } from '@corral/contracts';
import {
  Button,
  CompositionGrid,
  type CompositionSize,
  cn,
  fontWeights,
  Select,
  ValueChange,
} from '@corral/react/components';
import { ChevronRight, CircleAlert, FileDiff, ImageIcon } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { screenSequence, useCaptureText } from '../../../workbench/autoCaptureMessages.ts';
import { BriefVisual } from '../../../workbench/BriefComparison.tsx';
import { BriefExcerpt, type BriefFileLink } from '../../../workbench/BriefExcerpt.tsx';
import { reviewSessionSearch } from '../../../workbench/panels/routes.ts';
import { reviewOpeningState } from '../../../workbench/runReview.ts';
import {
  classifyVisualPair,
  preferredVisualPair,
  viewportLabel,
} from '../../../workbench/visualPairs.ts';
import { captureWidth } from './BriefBlock.tsx';
import { CaptureImages } from './CaptureImages.tsx';

const semibold = { fontVariationSettings: fontWeights.semibold };
const SCREEN_HEIGHT = { strong: 70, normal: 50, quiet: 32 };
type Part<K extends BriefPart['kind']> = Extract<BriefPart, { kind: K }>;
type Shared = {
  presentation: BriefPresentation;
  imageUrl: (captureId: string) => string;
  fileLink?: BriefFileLink | undefined;
  repeated?: ReadonlySet<BriefPart> | undefined;
  chapter?: boolean;
};

const screenKey = ({ route, actions = [], ready }: Part<'screen'>['screen']) =>
  JSON.stringify([route, actions, ready]);
export function placedScreens(presentation: BriefPresentation | undefined) {
  const parts = [
    ...(presentation?.composition?.sections ?? []).flatMap(({ cells }) =>
      cells.map(({ part }) => part),
    ),
    ...(presentation?.chapters ?? []).flatMap(({ part }) => part ?? []),
  ].filter((part) => part.kind === 'screen');
  const explained = new Set(parts.flatMap(({ gap, screen }) => (gap ? screenKey(screen) : [])));
  return {
    pending: parts.some(({ gap }) => gap?.state === 'pending'),
    identical: parts.some(({ gap }) => gap?.state === 'identical'),
    has: (screen: Part<'screen'>['screen']) => explained.has(screenKey(screen)),
  };
}

function repeatedScreens(sections: NonNullable<BriefPresentation['composition']>['sections']) {
  const named = new Set<string>();
  const repeated = new Set<BriefPart>();
  for (const { part } of sections.flatMap(({ cells }) => cells)) {
    if (part.kind !== 'screen' || !part.pairs.length) continue;
    const key = screenKey(part.screen);
    if (named.has(key)) repeated.add(part);
    named.add(key);
  }
  return repeated;
}

const smallScreen = ({ head }: VisualCapturePair) => head.width <= 520 && head.height > head.width;

function partSize(part: BriefPart): CompositionSize {
  if (part.kind === 'diagram') return 'wide';
  if (part.kind === 'values' || part.kind === 'text') return 'compact';
  if (part.kind !== 'screen') return 'regular';
  if (!part.pairs.length) return part.fallback ? partSize(part.fallback) : 'regular';
  const single = part.view === 'before' || part.view === 'after';
  return single && part.pairs.every(smallScreen) ? 'compact' : 'regular';
}

function useGapText() {
  const t = useCaptureText();
  const change = useTranslations('BriefChange');
  const size = (label: string) => {
    const name = label.toLowerCase();
    return name === 'desktop' || name === 'mobile' ? t(name) : label;
  };
  return ({ state, reason, viewports, previousOnly }: BriefScreenGap) => {
    if (state === 'pending') return t('capturing');
    if (state === 'approval') return change('screenNeedsApproval');
    if (state === 'identical') return t('identicalCapture');
    return [
      viewports ? t('missedAt', { viewports: viewports.map(size).join(' · ') }) : null,
      previousOnly ? t('previousUnavailable') : null,
      reason ? t(`screenFailure.${reason}`) : t('notCaptured'),
    ]
      .filter(Boolean)
      .join(' ');
  };
}

function ScreenPart({ part, shared }: { part: Part<'screen'>; shared: Shared }) {
  const t = useTranslations('ProofBrief.visual');
  const capture = useCaptureText();
  const gapText = useGapText();
  const [chosen, setChosen] = useState<string>();
  const { pairs, gap, screen, fallback, emphasis = 'normal', view } = part;
  const themes = new Set(pairs.map(({ theme }) => theme));
  const name = ({ viewport, theme }: VisualCapturePair) =>
    [viewportLabel(viewport), themes.size > 1 ? t(`themes.${theme}`) : null]
      .filter(Boolean)
      .join(' · ');
  const pair = pairs.find((item) => name(item) === chosen) ?? preferredVisualPair(pairs);
  const actual = pair?.screen ?? screen;
  const steps = screenSequence(capture, actual, true);
  const notice = gap ? (
    <div
      data-screen-gap={gap.state}
      className={cn(
        'flex min-w-0 flex-col items-start gap-2 wrap-anywhere',
        !pair && !fallback && 'rounded-lg border border-dashed border-border p-3',
      )}
    >
      <p className="m-0 flex items-start gap-1.5 text-caption text-muted-foreground">
        <ImageIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {gapText(gap)}
      </p>
      {!pair || fallback ? <p className="m-0 text-caption text-muted-foreground">{steps}</p> : null}
      {gap.reached ? (
        <div className="flex max-w-full flex-col gap-1">
          <span className="text-caption text-muted-foreground">{capture('reached')}</span>
          <img
            src={shared.imageUrl(gap.reached.captureId)}
            alt={capture('reached')}
            width={gap.reached.width}
            height={gap.reached.height}
            loading="lazy"
            className="max-h-40 w-auto max-w-full self-start rounded-lg border border-border object-contain"
          />
        </div>
      ) : null}
    </div>
  ) : null;
  if (fallback) {
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <PartView part={fallback} shared={shared} />
        {notice}
      </div>
    );
  }
  if (!pair) return notice;
  const options = [...new Set(pairs.map(name))];
  const same = classifyVisualPair(pair) === 'unchanged';
  const route =
    shared.repeated?.has(part) && screenKey(actual) === screenKey(screen)
      ? null
      : screenSequence(capture, actual);
  const details = [options.length === 1 ? name(pair) : null, route].filter(Boolean).join(' · ');
  return (
    <div className="group/capture relative flex min-w-0 flex-col gap-2">
      {captureWidth}
      {options.length > 1 ? (
        <Select
          variant="chip"
          label={t('viewport')}
          value={name(pair)}
          onValueChange={setChosen}
          options={options.map((value) => ({ value, label: value }))}
          className="max-w-full self-start"
        />
      ) : null}
      <CaptureImages
        key={name(pair)}
        pair={pair}
        placed={{
          view: same && (view === 'change' || view === 'compare') ? 'after' : view,
          maxDvh: SCREEN_HEIGHT[emphasis],
          dense: !!shared.chapter,
        }}
        description={[steps, name(pair)].join(' · ')}
        controls={null}
        imageUrl={shared.imageUrl}
        expandable
      />
      {details ? (
        <p className="m-0 text-caption text-muted-foreground wrap-anywhere">{details}</p>
      ) : null}
      {notice ??
        (same ? (
          <p data-screen-gap="identical" className="m-0 text-caption wrap-anywhere">
            {capture('identicalCapture')}
          </p>
        ) : null)}
    </div>
  );
}

const LONG_VALUE = 16;
function ValueRow({
  row: { label, before, after, source },
  emphasis = 'normal',
  fileLink,
}: {
  row: BriefValueRow;
  emphasis?: BriefPart['emphasis'] | 'normal';
  fileLink?: BriefFileLink | undefined;
}) {
  const t = useTranslations('BriefChange');
  const long = Math.max(before?.length ?? 0, after?.length ?? 0) > LONG_VALUE;
  const place = source ? `${source.path}:${source.line}` : '';
  return (
    <li className="flex min-w-0 flex-col gap-1.5" data-verified={!!source}>
      <span className="text-body wrap-anywhere">{label}</span>
      <ValueChange
        before={before}
        after={after}
        claimed={!source}
        size={long || emphasis === 'quiet' ? 'small' : emphasis === 'strong' ? 'large' : 'medium'}
        labels={{
          before: t('before'),
          after: t('after'),
          added: t('emptyBefore'),
          removed: t('emptyAfter'),
        }}
      />
      {source ? (
        <div className="flex min-w-0 flex-col items-start text-caption">
          <code dir="auto" className="min-w-0 max-w-full wrap-anywhere">
            {source.text}
          </code>
          {fileLink ? (
            <Button
              size="row-compact"
              variant="ghost"
              className="-ms-1 max-w-full gap-1 px-1 text-muted-foreground"
              aria-label={`${t('code')} · ${place}`}
              render={fileLink(source.path, source)}
            >
              <FileDiff aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 wrap-anywhere">{place}</span>
            </Button>
          ) : (
            <span className="text-muted-foreground wrap-anywhere">{place}</span>
          )}
        </div>
      ) : (
        <p className="m-0 flex items-start gap-1 text-caption text-muted-foreground">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {t('valueUnverified')}
        </p>
      )}
    </li>
  );
}

function PartView({ part, shared }: { part: BriefPart; shared: Shared }) {
  const t = useTranslations('BriefChange');
  const { emphasis } = part;
  const text =
    part.kind === 'text' ? (
      <p
        className={cn(
          'm-0 max-w-[65ch] whitespace-pre-wrap wrap-anywhere',
          emphasis === 'strong'
            ? 'text-subtitle'
            : emphasis === 'quiet'
              ? 'text-caption text-muted-foreground'
              : 'text-body',
        )}
        style={emphasis === 'strong' ? semibold : undefined}
      >
        {part.text}
      </p>
    ) : null;
  if (text && !part.caption) return text;
  const caption = part.caption ?? (part.kind === 'screen' ? part.screen.focus : undefined);
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-2">
      {caption ? (
        <figcaption
          className={cn(
            'wrap-anywhere',
            emphasis === 'strong'
              ? 'text-subtitle'
              : emphasis === 'quiet'
                ? 'text-caption text-muted-foreground'
                : 'text-body',
          )}
          style={emphasis === 'quiet' ? undefined : semibold}
        >
          {caption}
        </figcaption>
      ) : null}
      {part.kind === 'text' ? (
        text
      ) : part.kind === 'screen' ? (
        <ScreenPart part={part} shared={shared} />
      ) : part.kind === 'values' ? (
        <ul className="m-0 flex min-w-0 list-none flex-col gap-4 p-0">
          {part.rows.map((row, position) => (
            <ValueRow
              key={JSON.stringify([row.label, row.source?.path, position])}
              row={row}
              emphasis={emphasis}
              fileLink={shared.fileLink}
            />
          ))}
        </ul>
      ) : part.kind === 'diagram' ? (
        <BriefVisual
          featured
          block={part.block}
          presentation={shared.presentation}
          fileLink={shared.fileLink}
        />
      ) : part.excerpt ? (
        <BriefExcerpt excerpt={part.excerpt} fileLink={shared.fileLink} />
      ) : (
        <p className="m-0 text-caption text-muted-foreground wrap-anywhere">
          <code>{part.path}</code> · {t('unavailable')}
        </p>
      )}
    </figure>
  );
}

function Uncovered({
  files: { paths, count },
  fileLink,
}: {
  files: NonNullable<BriefPresentation['uncovered']>;
  fileLink?: BriefFileLink | undefined;
}) {
  const t = useTranslations('BriefChange');
  return (
    <details data-testid="brief-uncovered" className="min-w-0 text-caption">
      <summary className="cursor-pointer py-2">{t('uncovered', { count })}</summary>
      <ul className="m-0 grid min-w-0 list-none gap-0.5 p-0">
        {paths.map((path) => (
          <li key={path} className="min-w-0 wrap-anywhere">
            {fileLink ? (
              <Button
                size="row-compact"
                variant="ghost"
                className="-ms-1 max-w-full px-1"
                render={fileLink(path)}
              >
                <span className="min-w-0 wrap-anywhere">{path}</span>
              </Button>
            ) : (
              path
            )}
          </li>
        ))}
        {count > paths.length ? (
          <li className="text-muted-foreground">
            {t('plusFiles', { count: count - paths.length })}
          </li>
        ) : null}
      </ul>
    </details>
  );
}

function Chapter({
  chapter: { runId, number, title, files, part, sources },
  sessionId,
  shared,
}: {
  chapter: BriefChapter;
  sessionId: string;
  shared: Shared;
}) {
  const t = useTranslations('BriefChange');
  const recorded = (file?: string, source?: Parameters<BriefFileLink>[1]) => (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId }}
      search={reviewSessionSearch({ scope: 'run', runId, ...(file ? { file } : {}) })}
      state={reviewOpeningState(
        runId,
        file && source ? { path: file, line: source.line, side: source.side } : undefined,
      )}
    />
  );
  const standing = [
    files.later ? t('changedLater', files) : null,
    files.gone ? t('changeGone', files) : null,
  ].filter(Boolean);
  return (
    <li
      data-brief-chapter={runId}
      className="grid min-w-0 gap-3 border-t border-border pt-3 first:border-t-0 first:pt-0 group-data-min-40/comparison:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] group-data-min-40/comparison:gap-5"
    >
      <div className="flex min-w-0 flex-col items-start gap-1">
        <h3 className="m-0 text-subtitle wrap-anywhere">
          <bdi style={semibold}>{title}</bdi>{' '}
          {standing.length ? (
            <span className="ms-1 inline-block text-caption text-muted-foreground">
              {t('pastDescription', { number })}
            </span>
          ) : null}
        </h3>
        {standing.length ? (
          <p className="m-0 text-caption text-muted-foreground">{standing.join(' ')}</p>
        ) : null}
        <Button
          variant="ghost"
          size="compact"
          className="-ms-3"
          data-brief-run={runId}
          render={recorded()}
        >
          {t('recordedEdit', { number })}
          <ChevronRight aria-hidden />
        </Button>
      </div>
      {part ? (
        <PartView
          part={part}
          shared={{
            ...shared,
            chapter: true,
            fileLink: shared.fileLink && recorded,
            presentation: { sources: sources ?? [], excerpts: [], provisional: false },
          }}
        />
      ) : null}
    </li>
  );
}

export function BriefComposition({ sessionId, ...shared }: Shared & { sessionId: string }) {
  const { composition, chapters, uncovered } = shared.presentation;
  if (!composition && !chapters) return null;
  const placed = { ...shared, repeated: repeatedScreens(composition?.sections ?? []) };
  return (
    <div
      data-testid="brief-composition"
      className={cn('flex min-w-0 flex-col gap-8', !composition?.summary && 'pt-3')}
    >
      {composition?.summary ? (
        <p className="m-0 -mt-2 max-w-[65ch] text-body whitespace-pre-wrap wrap-anywhere">
          {composition.summary}
        </p>
      ) : null}
      {composition?.sections.map(({ title, text, columns, cells }, position) => (
        <section
          key={JSON.stringify([position, title, cells.map(({ part }) => part.id)])}
          aria-label={title}
          className="flex min-w-0 flex-col gap-3"
        >
          {title ? (
            <h3 className="m-0 text-subtitle wrap-anywhere" style={semibold}>
              {title}
            </h3>
          ) : null}
          {text ? (
            <p className="m-0 max-w-[65ch] text-body whitespace-pre-wrap wrap-anywhere">{text}</p>
          ) : null}
          <CompositionGrid
            columns={columns}
            items={cells.map(({ column, row, part }) => ({
              id: part.id,
              column,
              row,
              size: partSize(part),
              content: <PartView part={part} shared={placed} />,
            }))}
          />
        </section>
      ))}
      {chapters ? (
        <ol className="m-0 flex min-w-0 list-none flex-col gap-4 p-0">
          {chapters.map((chapter) => (
            <Chapter key={chapter.runId} chapter={chapter} sessionId={sessionId} shared={shared} />
          ))}
        </ol>
      ) : null}
      {uncovered ? <Uncovered files={uncovered} fileLink={shared.fileLink} /> : null}
    </div>
  );
}
