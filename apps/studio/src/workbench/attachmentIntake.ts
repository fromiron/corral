import { TEXT_ATTACHMENT_MAX_BYTES } from '@corral/contracts';
import { BROWSER_IMAGE_TYPES } from '@corral/react';
import { PDF_MAX_BYTES, type PdfRefusal } from './pdfExtract.ts';

export const IMAGE_SOURCE_MAX_BYTES = 10 * 1024 * 1024;

export type AttachRefusal =
  | 'unsupported'
  | 'imagesUnavailable'
  | 'imageLimit'
  | 'imageTooLarge'
  | 'imageFailed'
  | 'textLimit'
  | 'textTooLarge'
  | 'notText'
  | 'pdfEncrypted'
  | 'pdfNoText'
  | 'pdfTooLarge'
  | 'pdfTextTooLong'
  | 'pdfUnreadable'
  | 'attachBusy'
  | 'sendBusy';

export interface RefusedFile {
  name: string;
  reason: AttachRefusal;
}

export const PDF_REFUSALS: Record<PdfRefusal, AttachRefusal> = {
  encrypted: 'pdfEncrypted',
  no_text: 'pdfNoText',
  too_large: 'pdfTooLarge',
  too_long: 'pdfTextTooLong',
  unreadable: 'pdfUnreadable',
};

const SOURCE_FILE =
  /\.(txt|md|markdown|json|csv|ts|tsx|js|jsx|py|css|html|xml|ya?ml|log|toml|sql|go|rs|java|c|cpp|h|sh)$/i;

export const isImageFile = (file: File) => BROWSER_IMAGE_TYPES.includes(file.type);
export const isPdfFile = (file: File) =>
  file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
export const isTextFile = (file: File) =>
  file.type.startsWith('text/') || SOURCE_FILE.test(file.name);

export function sortFiles(
  files: readonly File[],
  room: { images: number | null; texts: number },
): { images: File[]; texts: File[]; refused: RefusedFile[] } {
  const images: File[] = [];
  const texts: File[] = [];
  const refused: RefusedFile[] = [];
  const refuse = (file: File, reason: AttachRefusal) => refused.push({ name: file.name, reason });
  for (const file of files) {
    if (isImageFile(file)) {
      if (room.images === null) refuse(file, 'imagesUnavailable');
      else if (file.size > IMAGE_SOURCE_MAX_BYTES) refuse(file, 'imageTooLarge');
      else if (images.length >= room.images) refuse(file, 'imageLimit');
      else images.push(file);
    } else if (isPdfFile(file)) {
      if (file.size > PDF_MAX_BYTES) refuse(file, 'pdfTooLarge');
      else if (texts.length >= room.texts) refuse(file, 'textLimit');
      else texts.push(file);
    } else if (isTextFile(file)) {
      if (file.size > TEXT_ATTACHMENT_MAX_BYTES) refuse(file, 'textTooLarge');
      else if (texts.length >= room.texts) refuse(file, 'textLimit');
      else texts.push(file);
    } else refuse(file, 'unsupported');
  }
  return { images, texts, refused };
}

const PASTED_IMAGE = /^pasted-image(?:-(\d+))?\.png$/;
const UNNAMED_IMAGE = /^image\.\w+$/i;

export function namePastedImages(files: readonly File[], taken: readonly string[]): File[] {
  let last = taken.reduce((highest, name) => {
    const match = PASTED_IMAGE.exec(name);
    return match ? Math.max(highest, Number(match[1] ?? 1)) : highest;
  }, 0);
  return files.map((file) => {
    if (!isImageFile(file) || !UNNAMED_IMAGE.test(file.name)) return file;
    last += 1;
    return new File([file], last === 1 ? 'pasted-image.png' : `pasted-image-${last}.png`, {
      type: file.type,
      lastModified: file.lastModified,
    });
  });
}
