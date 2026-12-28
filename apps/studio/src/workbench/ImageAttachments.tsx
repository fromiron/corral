import type { ImageAttachment } from '@corral/contracts';
import { normalizeBrowserImage } from '@corral/react';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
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
