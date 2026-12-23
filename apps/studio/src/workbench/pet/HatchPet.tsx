import type { PetsClient } from '@corral/client';
import type { PetFace } from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  PetSprite,
  ScrollArea,
  Select,
  Textarea,
  Tooltip,
} from '@corral/react/components';
import { RefreshCw, X } from '@corral/react/icons';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useImageProfiles } from '../useImageProfiles.ts';
import { type Hatching, type PetOrder, useHatchery } from './hatchery.ts';
import { MOTIONS, PET_MOTIONS, PET_STYLES, type PetStyle } from './motions.ts';

export function HatchPetButton({ pets, onOpen }: { pets: PetsClient; onOpen: () => void }) {
  const t = useTranslations('HatchPet');
  const { hatching } = useHatchery(pets);
  return (
    <Button variant="tertiary" size="compact" onClick={onOpen}>
      {t(hatching.phase === 'asking' ? 'open' : 'resume')}
    </Button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <span aria-hidden className="pl-2.5 text-muted-foreground">
        {label}
      </span>
      {children}
    </div>
  );
}

function Stage({ portrait, drawing }: { portrait: string | null; drawing: boolean }) {
  return (
    <div
      className={cn(
        'grid h-64 place-items-center rounded-2xl bg-muted',
        drawing && 'animate-pulse motion-reduce:animate-none',
      )}
    >
      {portrait ? <img src={portrait} alt="" className="h-52 max-w-full object-contain" /> : null}
    </div>
  );
}

function Motions({
  hatching,
  onRedraw,
}: {
  hatching: Hatching;
  onRedraw: (motion: (typeof MOTIONS)[number]) => void;
}) {
  const t = useTranslations('HatchPet');
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {MOTIONS.map((motion) => {
        const state = hatching.motions[motion] ?? 'waiting';
        const name = t(`motions.${motion}`);
        return (
          <li key={motion} className="flex min-w-0 flex-col rounded-xl bg-muted p-2">
            <span className="grid h-28 place-items-center">
              {state === 'done' && hatching.sheet ? (
                <PetSprite src={hatching.sheet} size={96} loop={PET_MOTIONS[motion]} />
              ) : hatching.portrait ? (
                <img
                  src={hatching.portrait}
                  alt=""
                  className={cn(
                    'h-20 max-w-full object-contain opacity-25 grayscale',
                    state === 'drawing' && 'animate-pulse motion-reduce:animate-none',
                  )}
                />
              ) : null}
            </span>
            <span className="flex h-7 min-w-0 items-center justify-between gap-1 pl-1 text-caption">
              <span className={cn('truncate', state === 'failed' && 'text-danger')}>
                {name}
                <span className="sr-only">, {t(`states.${state}`)}</span>
              </span>
              {state === 'done' || state === 'failed' ? (
                <Tooltip content={t('again')}>
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t('redraw', { motion: name })}
                    onClick={() => onRedraw(motion)}
                  >
                    <RefreshCw aria-hidden />
                  </Button>
                </Tooltip>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function HatchPetDialog({
  pets,
  onMade,
  onClose,
}: {
  pets: PetsClient;
  onMade: (face: PetFace) => void;
  onClose: () => void;
}) {
  const t = useTranslations('HatchPet');
  const { hatchery, hatching } = useHatchery(pets);
  const images = useImageProfiles()?.filter(({ available }) => available) ?? null;
  const { phase, order, problem } = hatching;
  const [look, setLook] = useState(order?.look ?? '');
  const [style, setStyle] = useState<PetStyle>(order?.style ?? 'auto');
  const [profile, setProfile] = useState(order?.profileId);
  const [reference, setReference] = useState<File | undefined>(order?.reference);
  const [saving, setSaving] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const profileId = images?.some((image) => image.profileId === profile)
    ? profile
    : images?.[0]?.profileId;
  const wanted: PetOrder | null =
    profileId && (look.trim() || reference)
      ? { look: look.trim(), style, profileId, reference }
      : null;
  const drawn = MOTIONS.filter((motion) => hatching.motions[motion] === 'done').length;
  const drawing = Object.values(hatching.motions).some(
    (state) => state === 'waiting' || state === 'drawing',
  );
  const adopt = async () => {
    setSaving(true);
    setUnsaved(false);
    try {
      const face = await pets.save(await hatchery.pack());
      hatchery.discard();
      onMade(face);
      onClose();
    } catch {
      setUnsaved(true);
      setSaving(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent
        size="lg"
        position="top"
        className="grid max-h-[86dvh] origin-top grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
        </DialogHeader>
        <ScrollArea scrollFade className="-mx-4 -my-1 h-auto min-h-0 w-[calc(100%+2rem)]">
          <div className="grid gap-4 px-4 py-1 text-body">
            {phase === 'asking' ? (
              <>
                <Textarea
                  aria-label={t('look')}
                  value={look}
                  rows={4}
                  maxLength={1000}
                  placeholder={t('lookPlaceholder')}
                  onChange={(event) => setLook(event.target.value)}
                />
                <div className="flex min-w-0 items-center gap-2">
                  <input
                    ref={files}
                    type="file"
                    hidden
                    accept="image/png,image/jpeg,image/webp"
                    aria-label={t('reference')}
                    onChange={(event) => {
                      setReference(event.target.files?.[0] ?? reference);
                      event.target.value = '';
                    }}
                  />
                  <Button variant="tertiary" size="compact" onClick={() => files.current?.click()}>
                    {t('reference')}
                  </Button>
                  {reference ? (
                    <>
                      <span className="min-w-0 truncate text-caption text-muted-foreground">
                        {reference.name}
                      </span>
                      <Tooltip content={t('dropReference')}>
                        <Button
                          variant="ghost"
                          size="icon-compact"
                          aria-label={t('dropReference')}
                          onClick={() => setReference(undefined)}
                        >
                          <X aria-hidden />
                        </Button>
                      </Tooltip>
                    </>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:gap-3">
                  <Field label={t('style')}>
                    <Select
                      label={t('style')}
                      value={style}
                      onValueChange={setStyle}
                      options={PET_STYLES.map((value) => ({ value, label: t(`styles.${value}`) }))}
                    />
                  </Field>
                  {images?.length ? (
                    <Field label={t('model')}>
                      <Select
                        label={t('model')}
                        value={profileId ?? ''}
                        onValueChange={setProfile}
                        options={images.map((image) => ({
                          value: image.profileId,
                          label: image.label,
                        }))}
                      />
                    </Field>
                  ) : null}
                </div>
                {images?.length === 0 ? <p role="status">{t('noModel')}</p> : null}
              </>
            ) : phase === 'moving' ? (
              <Motions hatching={hatching} onRedraw={hatchery.redraw} />
            ) : (
              <Stage portrait={hatching.portrait} drawing={phase === 'sketching'} />
            )}
            {unsaved || problem ? (
              <p role="alert" className="text-danger">
                {unsaved
                  ? t('unsaved')
                  : problem === 'unreadable'
                    ? t('unreadable')
                    : t('failed', { reason: problem?.said ?? '' })}
              </p>
            ) : null}
          </div>
        </ScrollArea>
        <DialogFooter>
          {phase === 'asking' ? (
            <Button disabled={!wanted} onClick={() => wanted && void hatchery.sketch(wanted)}>
              {t('sketch')}
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                tone="destructive"
                className="mr-auto"
                disabled={saving}
                onClick={() => hatchery.discard()}
              >
                {t('discard')}
              </Button>
              {phase === 'sketching' ? (
                <span role="status" className="self-center text-muted-foreground">
                  {t('sketching')}
                </span>
              ) : phase === 'sketched' ? (
                <>
                  <Button variant="tertiary" onClick={() => order && void hatchery.sketch(order)}>
                    {t('again')}
                  </Button>
                  <Button onClick={() => hatchery.animate()}>
                    {t('animate', { count: MOTIONS.length })}
                  </Button>
                </>
              ) : (
                <Button
                  disabled={drawing || drawn < MOTIONS.length || saving}
                  onClick={() => void adopt()}
                >
                  {drawing ? t('progress', { drawn, count: MOTIONS.length }) : t('use')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
