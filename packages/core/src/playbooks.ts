import {
  BUILTIN_PLAYBOOKS,
  BUILTIN_PLAYBOOKS_KO,
  canonicalJson,
  PlaybookContent,
  type PlaybookScope,
  type PlaybookSelection,
  type PlaybookSnapshot,
} from '@corral/contracts';
import { sha256Hex } from './definition-hash.ts';

export function playbookSnapshot(scope: PlaybookScope, input: PlaybookContent): PlaybookSnapshot {
  const content = PlaybookContent.parse(input);
  return { scope, id: content.id, hash: sha256Hex(canonicalJson(content)), content };
}

export function builtinPlaybooks(locale: 'en' | 'ko' = 'en'): PlaybookSnapshot[] {
  const books = locale === 'ko' ? BUILTIN_PLAYBOOKS_KO : BUILTIN_PLAYBOOKS;
  return books.map((content) => playbookSnapshot('builtin', content));
}

export function resolveBuiltinPlaybook(selection: PlaybookSelection): PlaybookSnapshot | null {
  if (selection.kind === 'draft') return playbookSnapshot('draft', selection.content);
  const { scope, id, hash } = selection.ref;
  if (scope !== 'builtin') return null;
  for (const list of [BUILTIN_PLAYBOOKS, BUILTIN_PLAYBOOKS_KO]) {
    const content = list.find((item) => item.id === id);
    if (content) {
      const book = playbookSnapshot('builtin', content);
      if (book.hash === hash) return book;
    }
  }
  return null;
}
