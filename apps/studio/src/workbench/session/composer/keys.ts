import { textAttachmentKey } from '@corral/contracts';
import type { SessionEntry } from '@corral/core';
import { type KeyboardEvent, useState } from 'react';
import type { ComposerDraftState } from './useComposerDraft.ts';

// ↑/↓ in an empty box recall earlier requests. The send keys are the input's (ComposerInput).

export function useComposerKeys({
  draft,
  entries,
  write,
}: {
  draft: Pick<
    ComposerDraftState,
    'text' | 'references' | 'attachments' | 'images' | 'resetAttachments' | 'restore'
  >;
  entries: SessionEntry[];
  write: (value: string) => void;
}) {
  const { text, attachments, images, resetAttachments, restore } = draft;
  const [recall, setRecall] = useState(-1);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.shiftKey) return;
    const box = event.currentTarget;
    const empty = text === '' && !draft.references.length && !attachments.length && !images.length;
    if ((!empty && recall < 0) || box.selectionStart !== box.selectionEnd) return;
    const newest = new Map<string, SessionEntry>();
    for (const entry of entries.toReversed()) {
      if (entry.text.trim() && !newest.has(entry.text)) newest.set(entry.text, entry);
    }
    const history = [...newest.values()];
    const shown = history[recall];
    const recalled =
      shown &&
      text === shown.text &&
      sameKeys(
        attachments.map(textAttachmentKey),
        (shown.attachments ?? []).map(textAttachmentKey),
      ) &&
      sameKeys(
        images.map((image) => image.imageId),
        (shown.images ?? []).map((image) => image.imageId),
      );
    if (!empty && !recalled) return;
    const from = recalled ? recall : -1;
    const next = event.key === 'ArrowUp' ? from + 1 : from - 1;
    if (next < -1 || next >= history.length) return;
    event.preventDefault();
    setRecall(next);
    resetAttachments();
    const restored = history[next] ?? { text: '' };
    write(restored.text);
    restore(restored);
  };
  /** Typing leaves the recalled request. */
  const resetRecall = () => setRecall(-1);
  return { onKeyDown, resetRecall };
}

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);
