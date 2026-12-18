import type { PlaybookRef, PlaybookSelection, PlaybookSnapshot } from '@corral/contracts';
import { builtinPlaybooks, resolveBuiltinPlaybook } from '@corral/core';
import { usePlaybookName } from '@corral/react';
import { useTranslations } from 'use-intl';

export const builtinChoices = builtinPlaybooks();

export function selectionOf({ scope, id, hash }: PlaybookRef): PlaybookSelection {
  return { kind: 'saved', ref: { scope, id, hash } };
}

export function usePlaybookText() {
  const t = useTranslations('Playbooks');
  const title = usePlaybookName();
  return {
    title,
    label: (selection: PlaybookSelection) => {
      const snapshot = resolveBuiltinPlaybook(selection);
      return snapshot ? title(snapshot) : t('unavailable');
    },
    summary: (book: PlaybookSnapshot) =>
      book.scope === 'builtin' ? t(`summaries.${book.id}`) : book.content.instructions,
  };
}
