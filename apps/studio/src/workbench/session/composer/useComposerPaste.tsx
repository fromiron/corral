import { TEXT_ATTACHMENT_MAX_BYTES, type TextAttachment } from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { type ClipboardEvent, type KeyboardEvent, type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { Intake } from '../../fileDrop.ts';

export function useComposerPaste({
  intake,
  limit,
  textAttachable,
  attachBusy,
  addAttachment,
}: {
  intake: RefObject<Intake | null>;
  limit: number;
  textAttachable: boolean;
  attachBusy: boolean;
  addAttachment(attachment: TextAttachment): boolean;
}) {
  const tc = useTranslations('Composer');
  const [pasteStatus, setPasteStatus] = useState<
    'inline' | 'tooLarge' | 'full' | 'busy' | 'invalid' | null
  >(null);
  const inlinePasteKeyAt = useRef<number | null>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'v')
      inlinePasteKeyAt.current = performance.now();
    else inlinePasteKeyAt.current = null;
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const fromInlineKey =
      inlinePasteKeyAt.current !== null && performance.now() - inlinePasteKeyAt.current < 1000;
    inlinePasteKeyAt.current = null;
    setPasteStatus(null);
    const pasted = event.clipboardData.getData('text/plain');
    const pastedFiles = [...(event.clipboardData.files ?? [])];
    const richText =
      Boolean(pasted) && [...(event.clipboardData.types ?? [])].includes('text/html');
    if (pastedFiles.length && !richText) {
      event.preventDefault();
      intake.current?.(pastedFiles, true);
      return;
    }
    if (fromInlineKey || pasteStatus === 'inline') return;
    if (!pasted) return;
    const field = event.currentTarget;
    const replaced = field.selectionEnd - field.selectionStart;
    const length = field.value.length - replaced + pasted.replace(/\r\n?/g, '\n').length;
    if (length <= limit) return;
    event.preventDefault();
    if (new TextEncoder().encode(pasted).length > TEXT_ATTACHMENT_MAX_BYTES)
      return setPasteStatus('tooLarge');
    if (!textAttachable) return setPasteStatus('full');
    if (attachBusy) return setPasteStatus('busy');
    try {
      const attachment = createTextAttachment('pasted-text.txt', 'text/plain', pasted);
      if (!addAttachment(attachment)) setPasteStatus('full');
    } catch {
      setPasteStatus('invalid');
    }
  };
  return {
    onKeyDown,
    onPaste,
    refused: pasteStatus !== null && pasteStatus !== 'inline',
    inline: () => setPasteStatus('inline'),
    onEdit: () => {
      if (pasteStatus !== 'inline') setPasteStatus(null);
    },
    notice: pasteStatus ? (
      <p role="status" className="text-caption text-muted-foreground">
        {tc(`paste.${pasteStatus}`)}
      </p>
    ) : null,
  };
}
