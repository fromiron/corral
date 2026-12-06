import type { PullRequestDraft } from '@corral/contracts';
import { Checkbox, cn, focusRing } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { PROOF_HEADING, useImageReason } from './pullRequestImages.ts';

export type ProofImages = NonNullable<PullRequestDraft['proofImages']>;
type Pair = ProofImages['eligiblePairs'][number];

export const uploadable = (images: ProofImages | undefined) =>
  Boolean(images?.configured && images.consentFingerprint && images.eligiblePairs.length);

export function PullRequestCaptures({
  images,
  checked,
  heading,
  disabled,
  imageUrl,
  onToggle,
}: {
  images: ProofImages | undefined;
  checked: boolean;
  heading: boolean;
  disabled: boolean;
  imageUrl: (captureId: string) => string;
  onToggle(): void;
}) {
  const t = useTranslations('PullRequests');
  const ti = useTranslations('PullRequestImages');
  const reason = useImageReason();
  if (!images?.configured || images.unavailableReason === 'none_captured') return null;
  const caption = 'text-caption text-muted-foreground';
  if (images.unavailableReason)
    return (
      <p data-pull-request-captures={images.unavailableReason} className={caption}>
        {images.unavailableReason === 'untrusted_project'
          ? reason('untrusted_project', null)
          : t(`dialog.captures.unavailable.${images.unavailableReason}`)}
      </p>
    );
  const count = images.eligiblePairs.length;
  const stale = images.stalePairCount ? (
    <p className={caption}>{t('dialog.captures.stale', { count: images.stalePairCount })}</p>
  ) : null;
  if (!count)
    return (
      <div data-pull-request-captures="stale" className="flex flex-col gap-2">
        {stale}
      </div>
    );
  const { destination } = images;
  return (
    <div data-pull-request-captures="ready" className="flex min-w-0 flex-col gap-2">
      <Checkbox
        label={t('dialog.captures.upload', { count })}
        checked={checked && heading && Boolean(images.consentFingerprint)}
        disabled={disabled || !heading || !images.consentFingerprint}
        onToggle={onToggle}
      />
      {destination ? (
        <p className={cn(caption, 'font-mono wrap-anywhere')}>
          {ti('destination', { repository: destination.repository, branch: destination.branch })}
        </p>
      ) : null}
      {destination?.visibility ? (
        <p
          className={cn(
            'text-caption',
            destination.visibility === 'public' ? 'text-foreground' : 'text-muted-foreground',
          )}
        >
          {ti(`visibility.${destination.visibility}`)}
        </p>
      ) : null}
      <section
        aria-label={t('dialog.captures.pairs')}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a row of capture pairs wider than the dialog scrolls inside itself and must be reachable by keyboard
        tabIndex={0}
        data-capture-pairs=""
        className={cn(
          'flex min-w-0 gap-3 overflow-x-auto rounded-lg pb-1 contain-inline-size',
          focusRing,
        )}
      >
        {images.eligiblePairs.map((pair) => (
          <PairThumbnails key={pair.pairKey} pair={pair} imageUrl={imageUrl} />
        ))}
      </section>
      {stale}
      <p role="status" className={cn(caption, 'empty:hidden')}>
        {heading ? null : t('dialog.captures.headingRemoved', { heading: PROOF_HEADING })}
      </p>
      {images.consentFingerprint ? null : (
        <p className={caption}>{t('dialog.captures.notReady')}</p>
      )}
    </div>
  );
}

function PairThumbnails({
  pair,
  imageUrl,
}: {
  pair: Pair;
  imageUrl: (captureId: string) => string;
}) {
  const t = useTranslations('PullRequests');
  const tv = useTranslations('ProofBrief.visual');
  const theme = tv(`themes.${pair.theme}`);
  const size = `${pair.viewport.width}×${pair.viewport.height}`;
  return (
    <figure className="m-0 flex shrink-0 flex-col gap-1">
      <div className="flex gap-1">
        {(['base', 'head'] as const).map((side) => (
          <img
            key={side}
            src={imageUrl(side === 'base' ? pair.baseCaptureId : pair.headCaptureId)}
            alt={t('dialog.captures.alt', {
              side: tv(side),
              scenario: pair.scenarioId,
              width: pair.viewport.width,
              height: pair.viewport.height,
              theme,
            })}
            loading="lazy"
            style={{ aspectRatio: `${pair.viewport.width} / ${pair.viewport.height}` }}
            className="block h-20 w-auto max-w-36 rounded-lg bg-muted object-contain object-top"
          />
        ))}
      </div>
      <figcaption className="max-w-72 truncate text-caption text-muted-foreground">
        {pair.scenarioId} · {size} · {theme}
      </figcaption>
    </figure>
  );
}
