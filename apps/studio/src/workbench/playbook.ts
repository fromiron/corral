import {
  ModelChoice,
  type PlaybookCatalog,
  type PlaybookFile,
  type PlaybookPreference,
  type PlaybookRef,
  type PlaybookSelection,
  type PlaybookSnapshot,
} from '@corral/contracts';
import { builtinPlaybooks, playbookRef, resolveBuiltinPlaybook } from '@corral/core';
import { usePlaybookName } from '@corral/react';
import { useLocale, useTranslations } from 'use-intl';

const builtins = { en: builtinPlaybooks(), ko: builtinPlaybooks('ko') };

export const bookKey = (book: PlaybookRef) =>
  [book.scope, book.source ?? '', book.id, book.hash].join('/');
export function selectionOf(book: PlaybookRef): PlaybookSelection {
  return { kind: 'saved', ref: playbookRef(book) };
}
export function saveReviewer(book: PlaybookSnapshot, reviewer: ModelChoice | undefined) {
  try {
    const key = `corral:reviewer:${bookKey(book)}`;
    if (reviewer && book.content.independentReview)
      localStorage.setItem(key, JSON.stringify(reviewer));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function preferenceOf(book: PlaybookSnapshot): PlaybookPreference {
  const selected = selectionOf(book);
  if (book.content.independentReview) {
    try {
      const chosen = ModelChoice.safeParse(
        JSON.parse(localStorage.getItem(`corral:reviewer:${bookKey(book)}`) ?? 'null'),
      );
      if (chosen.success) return { ...selected, reviewer: chosen.data };
    } catch {}
  }
  return selected;
}

export function readableBook(file: PlaybookFile) {
  return file.trusted && !file.missing.checkIds.length && !file.missing.skills.length;
}
export function selectedBook(selection: PlaybookSelection, catalog?: PlaybookCatalog | null) {
  return (
    resolveBuiltinPlaybook(selection) ??
    (selection.kind === 'saved'
      ? catalog?.files.find((f) => bookKey(f.snapshot) === bookKey(selection.ref))?.snapshot
      : null) ??
    null
  );
}

export function usePlaybookText(catalog?: PlaybookCatalog | null) {
  const t = useTranslations('Playbooks');
  const title = usePlaybookName();
  const locale = useLocale();
  return {
    builtinChoices: locale === 'ko' ? builtins.ko : builtins.en,
    title,
    label: (selection: PlaybookSelection) => {
      const snapshot = selectedBook(selection, catalog);
      return snapshot
        ? title(snapshot)
        : selection.kind === 'saved' && selection.ref.scope !== 'builtin'
          ? title(selection.ref)
          : t('unavailable');
    },
    summary: (book: PlaybookSnapshot) =>
      book.scope === 'builtin' ? t(`summaries.${book.id}`) : book.content.instructions,
  };
}
