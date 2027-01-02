import type { ProofReferenceImage } from '@corral/contracts';
import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  fontWeights,
  rowClass,
} from '@corral/react/components';
import { Bot } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useCaptureText } from './autoCaptureMessages.ts';
import { cropScene } from './captureCrop.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

export function SingleScreens({ images }: { images: readonly ProofReferenceImage[] }) {
  const t = useCaptureText();
  const kind = images[0]?.kind === 'head_only' ? 'afterOnly' : 'duringWork';
  const groups = Map.groupBy(images, ({ focus, route }) => JSON.stringify([focus, route]));
  return (
    <section
      aria-label={t(kind)}
      data-testid="single-screens"
      className="flex min-w-0 flex-col gap-3"
    >
      <p className="m-0 text-caption text-muted-foreground">
        <span className="text-foreground" style={semibold}>
          {t(kind)}
        </span>
        {kind === 'afterOnly' ? <> · {t('noBefore')}</> : null}
      </p>
      {[...groups].map(([key, screens]) => (
        <figure key={key} className="m-0 flex min-w-0 flex-col gap-2">
          <figcaption className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 wrap-anywhere">
            {screens[0]?.focus ? (
              <span className="inline-flex min-w-0 items-start gap-1.5 text-body" style={semibold}>
                <Bot aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                {screens[0].focus}
              </span>
            ) : null}
            {screens[0]?.route ? (
              <code className="text-caption text-muted-foreground">{screens[0].route}</code>
            ) : null}
          </figcaption>
          <div className="flex min-w-0 flex-wrap items-start gap-3">
            {screens.map((image) => (
              <SingleScreen key={image.evidenceId} image={image} label={t(kind)} />
            ))}
          </div>
        </figure>
      ))}
    </section>
  );
}

function SingleScreen({ image, label }: { image: ProofReferenceImage; label: string }) {
  const capture = useTranslations('BriefCapture');
  const t = useCaptureText();
  const [broken, setBroken] = useState(false);
  const { url, focus, route, focusRegion } = image;
  const shot =
    image.width && image.height ? { width: image.width, height: image.height } : undefined;
  const crop = shot && focusRegion ? cropScene(focusRegion, shot) : undefined;
  const view = crop ?? shot;
  const name = [label, focus ?? route].filter(Boolean).join(' · ');
  const alt = shot ? `${name} · ${shot.width}×${shot.height}` : name;
  if (broken)
    return <p className="m-0 text-caption text-muted-foreground">{capture('imageFailed')}</p>;
  const picture = (
    <img
      src={url}
      alt={alt}
      onError={() => setBroken(true)}
      className={cn(view ? 'absolute max-w-none' : 'block max-h-[50dvh] max-w-full object-contain')}
      style={
        shot && view
          ? {
              width: `${(shot.width / view.width) * 100}%`,
              height: `${(shot.height / view.height) * 100}%`,
              left: `${(-(crop?.x ?? 0) / view.width) * 100}%`,
              top: `${(-(crop?.y ?? 0) / view.height) * 100}%`,
            }
          : undefined
      }
    />
  );
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`${t('openFull')} · ${alt}`}
          data-crop={crop ? `${crop.x},${crop.y},${crop.width},${crop.height}` : undefined}
          className={cn(
            rowClass,
            'relative isolate block max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-border bg-muted *:-z-10',
          )}
          style={
            view
              ? {
                  width: `min(${view.width * (crop ? 1.5 : 1)}px, ${(50 * view.width) / view.height}dvh)`,
                  aspectRatio: `${view.width} / ${view.height}`,
                }
              : undefined
          }
        >
          {picture}
        </button>
      </DialogTrigger>
      <DialogContent
        size="xl"
        position="top"
        className="top-4 flex min-w-0 flex-col gap-3 overflow-y-auto max-sm:w-[calc(100%-0.5rem)] max-sm:px-2 max-sm:py-4"
      >
        <DialogTitle className="pr-8 wrap-anywhere">{focus ?? label}</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {[focus ? label : null, route].filter(Boolean).join(' · ')}
        </DialogDescription>
        <img
          src={url}
          alt={alt}
          className="max-h-[80dvh] max-w-full self-center rounded-lg border border-border object-contain"
        />
      </DialogContent>
    </Dialog>
  );
}
