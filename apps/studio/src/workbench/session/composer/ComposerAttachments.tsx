import {
  IMAGE_MAX_COUNT,
  type ImageAttachment,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import { BROWSER_IMAGE_TYPES } from '@corral/react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  focusRing,
  Spinner,
} from '@corral/react/components';
import { FileText, ImageIcon, Paperclip, X } from '@corral/react/icons';
import { type ReactNode, type RefObject, type SetStateAction, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import {
  type AttachRefusal,
  namePastedImages,
  type RefusedFile,
  sortFiles,
} from '../../attachmentIntake.ts';
import type { Intake } from '../../fileDrop.ts';
import { useImageUploads } from '../../ImageAttachments.tsx';
import { useTextReads } from '../../TextAttachments.tsx';
import { SendAdviceStatus } from './SendAdvice.tsx';

const ACCEPTED_FILES =
  'text/*,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.css,.html,.xml,.yaml,.yml,.log,.toml,.sql,.go,.rs,.java,.c,.cpp,.h,.sh,.pdf,application/pdf';
const CHIP =
  'flex h-8 max-w-full items-center gap-1 rounded-lg bg-hover pr-0.5 pl-1.5 text-caption';
const OPENER = `flex h-6 min-w-0 items-center gap-1.5 rounded-sm pr-1 ${focusRing}`;
const ARRIVED_BUSY: ReadonlySet<AttachRefusal> = new Set(['attachBusy', 'sendBusy']);

type Preview = { image: ImageAttachment } | { file: TextAttachment };

type AttachmentProps = {
  sessionId: string;
  images: ImageAttachment[];
  heldImages: number;
  attachments: TextAttachment[];
  files: TextAttachment[];
  disabled: boolean;
  dropping: boolean;
  intake: RefObject<Intake | null>;
  imageFiles: RefObject<HTMLInputElement | null>;
  textFiles: RefObject<HTMLInputElement | null>;
  onImages(value: ImageAttachment[]): void;
  onAttachments(value: TextAttachment[]): void;
  onImagesBusy(busy: boolean): void;
  onAttachmentsBusy(busy: boolean): void;
};

export function ComposerAttachments({
  epoch = 0,
  children,
  advice,
  ...props
}: AttachmentProps & {
  epoch?: number;
  children?: ReactNode;
  advice?: ReactNode;
}) {
  const [state, setState] = useState({ epoch, refused: [] as RefusedFile[] });
  const refused = state.epoch === epoch ? state.refused : [];
  const setRefused = (update: SetStateAction<RefusedFile[]>) =>
    setState((current) => {
      if (current.epoch > epoch) return current;
      const previous = current.epoch === epoch ? current.refused : [];
      return { epoch, refused: typeof update === 'function' ? update(previous) : update };
    });
  return (
    <>
      <AttachmentPickers key={epoch} {...props} refused={refused} setRefused={setRefused} />
      {children}
      <SendAdviceStatus>{refused.length ? null : advice}</SendAdviceStatus>
    </>
  );
}

function AttachmentPickers({
  sessionId,
  images,
  heldImages,
  attachments,
  files,
  disabled,
  dropping,
  intake,
  imageFiles,
  textFiles,
  onImages,
  onAttachments,
  onImagesBusy,
  onAttachmentsBusy,
  refused,
  setRefused,
}: AttachmentProps & {
  refused: RefusedFile[];
  setRefused(value: SetStateAction<RefusedFile[]>): void;
}) {
  const { workspaces } = useServices();
  const t = useTranslations('Composer');
  const format = useFormatter();
  const uploads = useImageUploads({
    sessionId,
    value: images,
    onChange: onImages,
    onBusyChange: onImagesBusy,
  });
  const reads = useTextReads({
    value: attachments,
    onChange: onAttachments,
    onLoading: onAttachmentsBusy,
  });
  const serial = useRef(0);
  const [pending, setPending] = useState<{ id: number; file: File }[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const working = uploads.busy || reads.loading;
  const add = async (arrived: File[], pasted = false) => {
    if (!arrived.length) return;
    const busy = disabled || working;
    const incoming = pasted
      ? namePastedImages(arrived, [
          ...images.map((image) => image.name),
          ...pending.map((item) => item.file.name),
          ...(busy ? refused.map((item) => item.name) : []),
        ])
      : arrived;
    if (busy) {
      const reason: AttachRefusal = working ? 'attachBusy' : 'sendBusy';
      setRefused((said) => [...said, ...incoming.map((file) => ({ name: file.name, reason }))]);
      return;
    }
    const sorted = sortFiles(incoming, {
      images: uploads.available ? IMAGE_MAX_COUNT - images.length - heldImages : null,
      texts: TEXT_ATTACHMENT_MAX_COUNT - attachments.length,
    });
    setRefused(sorted.refused);
    setPending([...sorted.images, ...sorted.texts].map((file) => ({ id: ++serial.current, file })));
    const settled = (file: File) => setPending((list) => list.filter((item) => item.file !== file));
    const [imagesRefused, textsRefused] = await Promise.all([
      uploads.upload(sorted.images, settled),
      reads.read(sorted.texts),
    ]);
    setPending([]);
    setRefused((said) => [
      ...sorted.refused,
      ...imagesRefused,
      ...textsRefused,
      ...said.filter((item) => ARRIVED_BUSY.has(item.reason)),
    ]);
    return sorted.refused.length + imagesRefused.length + textsRefused.length === 0;
  };
  intake.current = add;
  const picker = (ref: RefObject<HTMLInputElement | null>, accept: string, label: string) => (
    <input
      ref={ref}
      type="file"
      multiple
      accept={accept}
      aria-label={label}
      className="sr-only"
      tabIndex={-1}
      disabled={disabled || working}
      onChange={(event) => {
        const picked = [...(event.target.files ?? [])];
        event.target.value = '';
        void add(picked);
      }}
    />
  );
  const chip = (
    key: string,
    name: string,
    mark: ReactNode,
    open: () => void,
    remove: ReactNode,
  ) => (
    <li key={key} data-attachment={name} className={CHIP}>
      <button type="button" aria-haspopup="dialog" className={OPENER} onClick={open}>
        {mark}
        <span className="truncate">{name}</span>
      </button>
      {remove}
    </li>
  );
  const shown = images.length + files.length + pending.length > 0 || dropping;
  const refusedText = refused.length
    ? t('notAttached', {
        items: format.list(
          [...new Set(refused.map((item) => item.reason))].map((reason) =>
            t('refusedFile', {
              name: format.list(
                refused.filter((item) => item.reason === reason).map((item) => item.name),
              ),
              reason: t(`refused.${reason}`, { max: IMAGE_MAX_COUNT }),
            }),
          ),
        ),
      })
    : null;
  return (
    <>
      {uploads.available
        ? picker(imageFiles, BROWSER_IMAGE_TYPES.join(','), t('attachImages'))
        : null}
      {picker(textFiles, ACCEPTED_FILES, t('attachText'))}
      {shown ? (
        <ul aria-label={t('attachmentStrip')} className="flex flex-wrap gap-1">
          {images.map((image) =>
            chip(
              image.imageId,
              image.name,
              workspaces ? (
                <img
                  src={workspaces.imageUrl(sessionId, image.imageId)}
                  alt=""
                  className="size-5 shrink-0 rounded-sm object-cover"
                />
              ) : (
                <ImageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              ),
              () => setPreview({ image }),
              <Button
                type="button"
                variant="ghost"
                size="icon-compact"
                disabled={disabled || working}
                aria-label={t('removeImage', { name: image.name })}
                onClick={() => onImages(images.filter((item) => item.imageId !== image.imageId))}
              >
                <X />
              </Button>,
            ),
          )}
          {files.map((file) =>
            chip(
              textAttachmentKey(file),
              file.name,
              <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
              () => setPreview({ file }),
              <Button
                type="button"
                variant="ghost"
                size="icon-compact"
                disabled={disabled || working}
                aria-label={t('removeAttachment', { name: file.name })}
                onClick={() =>
                  onAttachments(
                    attachments.filter(
                      (item) => textAttachmentKey(item) !== textAttachmentKey(file),
                    ),
                  )
                }
              >
                <X />
              </Button>,
            ),
          )}
          {pending.map(({ id, file }) => (
            <li key={id} aria-busy="true" className={`${CHIP} pr-2 text-muted-foreground`}>
              <Spinner />
              <span className="truncate">{file.name}</span>
              <span className="sr-only">{t('attaching')}</span>
            </li>
          ))}
          {dropping ? (
            <li
              data-drop-slot=""
              className="flex h-8 items-center gap-1.5 rounded-lg border border-emphasis border-dashed px-2 text-caption text-foreground"
            >
              <Paperclip aria-hidden className="size-3.5 shrink-0 text-emphasis" />
              {t('dropToAttach')}
            </li>
          ) : null}
        </ul>
      ) : null}
      {refusedText ? (
        <p
          role="alert"
          data-attachments-refused=""
          title={refusedText}
          className="line-clamp-2 px-2 text-caption break-words text-destructive"
        >
          {refusedText}
        </p>
      ) : null}
      <Dialog open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent size="lg" className="flex flex-col gap-3 p-6">
          {preview && 'image' in preview ? (
            <>
              <DialogTitle className="truncate pr-8">{preview.image.name}</DialogTitle>
              {workspaces ? (
                <img
                  src={workspaces.imageUrl(sessionId, preview.image.imageId)}
                  alt={preview.image.name}
                  className="max-h-[70dvh] w-full rounded-lg object-contain fill-group"
                />
              ) : null}
            </>
          ) : preview ? (
            <>
              <DialogTitle className="truncate pr-8">{preview.file.name}</DialogTitle>
              <pre className="max-h-[70dvh] overflow-auto whitespace-pre-wrap break-all rounded-lg fill-group p-3 text-caption">
                {preview.file.text}
              </pre>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
