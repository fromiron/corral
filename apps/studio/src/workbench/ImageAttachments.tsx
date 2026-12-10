import { IMAGE_MAX_COUNT, type ImageAttachment } from '@corral/contracts';
import { BROWSER_IMAGE_TYPES, normalizeBrowserImage } from '@corral/react';
import { Button } from '@corral/react/components';
import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import type { RefusedFile } from './attachmentIntake.ts';

export function ImageAttachmentList({
  sessionId,
  images,
}: {
  sessionId: string;
  images: ImageAttachment[];
}) {
  const { workspaces } = useServices();
  const t = useTranslations('Composer');
  if (!images.length || !workspaces) return null;
  return (
    <ul aria-label={t('imageAttachments')} className="flex flex-wrap gap-2">
      {images.map((image) => (
        <li key={image.imageId}>
          <details className="fill-group p-2 text-caption">
            <summary className="cursor-pointer">
              {image.name} · {image.width}×{image.height} · {image.sha256.slice(0, 12)}
            </summary>
            <img
              className="mt-2 max-h-80 max-w-full object-contain"
              src={workspaces.imageUrl(sessionId, image.imageId)}
              alt={image.name}
              loading="lazy"
            />
          </details>
        </li>
      ))}
    </ul>
  );
}

export function useImageUploads({
  sessionId,
  value,
  onChange,
  onBusyChange,
}: {
  sessionId: string;
  value: ImageAttachment[];
  onChange(value: ImageAttachment[]): void;
  onBusyChange(busy: boolean): void;
}) {
  const { mode, workspaces } = useServices();
  const request = useRef<AbortController | null>(null);
  const latest = useRef({ value, onChange, onBusyChange });
  latest.current = { value, onChange, onBusyChange };
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), []);
  const upload = async (
    files: File[],
    onSettled?: (file: File) => void,
  ): Promise<RefusedFile[]> => {
    if (!workspaces || !files.length) return [];
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    latest.current.onBusyChange(true);
    const images = [...latest.current.value];
    const refused: RefusedFile[] = [];
    try {
      for (const file of files) {
        try {
          const blob = await normalizeBrowserImage(file);
          if (controller.signal.aborted) return [];
          const image = await workspaces.uploadImage(sessionId, file.name, blob, controller.signal);
          if (controller.signal.aborted) return [];
          if (!images.some((item) => item.imageId === image.imageId)) images.push(image);
          latest.current.onChange([...images]);
        } catch {
          if (controller.signal.aborted) return [];
          refused.push({ name: file.name, reason: 'imageFailed' });
        }
        onSettled?.(file);
      }
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        latest.current.onBusyChange(false);
      }
    }
    return refused;
  };
  return { available: mode !== 'browser' && Boolean(workspaces), busy, upload };
}

export function ImageAttachmentPicker({
  sessionId,
  value,
  disabled,
  onChange,
  onBusyChange,
  inputRef,
  enabled = true,
  held = 0,
}: {
  sessionId: string;
  value: ImageAttachment[];
  /** Draft images shown elsewhere (a page note's screenshot): they count against the limit. */
  held?: number;
  disabled: boolean;
  onChange(value: ImageAttachment[]): void;
  onBusyChange(busy: boolean): void;
  inputRef?: RefObject<HTMLInputElement | null>;
  enabled?: boolean;
}) {
  const { mode } = useServices();
  const t = useTranslations('Composer');
  const format = useFormatter();
  const id = useId(),
    input = useRef<HTMLInputElement>(null);
  const { busy, upload } = useImageUploads({ sessionId, value, onChange, onBusyChange });
  const [error, setError] = useState<string | null>(null);
  if (mode === 'browser') return null;
  const pick = async (files: File[]) => {
    if (!files.length || busy) return;
    setError(null);
    if (files.length + value.length + held > IMAGE_MAX_COUNT) {
      setError(t('imageLimit'));
      return;
    }
    const failed = await upload(files);
    if (failed.length)
      setError(
        t('notAttached', {
          items: format.list(
            failed.map((item) =>
              t('refusedFile', {
                name: item.name,
                reason: t(`refused.${item.reason}`, { max: IMAGE_MAX_COUNT }),
              }),
            ),
          ),
        }),
      );
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        ref={inputRef ?? input}
        id={id}
        type="file"
        multiple
        accept={BROWSER_IMAGE_TYPES.join(',')}
        aria-label={t('attachImages')}
        className="sr-only"
        disabled={disabled || !enabled || busy}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          void pick(files);
        }}
      />
      {!inputRef ? (
        <Button
          variant="ghost"
          disabled={disabled || busy || value.length + held >= IMAGE_MAX_COUNT}
          onClick={() => input.current?.click()}
        >
          {t(busy ? 'imageUploading' : 'attachImages')}
        </Button>
      ) : null}
      {value.map((image) => (
        <Button
          key={image.imageId}
          variant="tertiary"
          disabled={disabled || busy}
          aria-label={t('removeImage', { name: image.name })}
          onClick={() => onChange(value.filter((item) => item.imageId !== image.imageId))}
        >
          {image.name} · {image.width}×{image.height} ×
        </Button>
      ))}
      {error ? (
        <p role="alert" className="w-full text-caption text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
