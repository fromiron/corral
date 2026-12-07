import {
  IMAGE_MAX_BYTES,
  QuestionAttachment,
  QuestionTextAttachment,
  TEXT_ATTACHMENT_MAX_BYTES,
} from '@corral/contracts';
import { createTextAttachment } from '@corral/core';

export const BROWSER_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

export function questionAttachmentKey(file: QuestionAttachment) {
  return JSON.stringify([file.name, file.kind === 'image_attachment' ? file.data : file.sha256]);
}

export async function normalizeBrowserImage(file: File): Promise<Blob> {
  if (!BROWSER_IMAGE_TYPES.includes(file.type) || file.size > 10 * 1024 * 1024)
    throw new Error('image source limit');
  const image = await createImageBitmap(file);
  try {
    if (!image.width || !image.height || image.width * image.height > 16_777_216)
      throw new Error('image pixel limit');
    const ratio = Math.min(1, 2048 / image.width, 2048 / image.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('image conversion unavailable');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob || blob.size > IMAGE_MAX_BYTES) throw new Error('normalized image limit');
    return blob;
  } finally {
    image.close();
  }
}

export async function prepareQuestionAttachment(file: File): Promise<QuestionAttachment> {
  if (BROWSER_IMAGE_TYPES.includes(file.type)) {
    const image = await normalizeBrowserImage(file);
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.readAsDataURL(image);
    });
    return QuestionAttachment.parse({ kind: 'image_attachment', name: file.name, data });
  }
  const type = QuestionTextAttachment.shape.mime.safeParse(file.type);
  const mime = type.success
    ? type.data
    : /\.(?:txt|md|markdown|json|csv)$/i.test(file.name)
      ? 'text/plain'
      : null;
  if (!mime || file.size > TEXT_ATTACHMENT_MAX_BYTES)
    throw new Error('unsupported text attachment');
  const contents = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  return QuestionTextAttachment.parse(createTextAttachment(file.name, mime, contents));
}
