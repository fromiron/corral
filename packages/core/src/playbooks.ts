import {
  BUILTIN_PLAYBOOKS,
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

export function builtinPlaybooks(): PlaybookSnapshot[] {
  return BUILTIN_PLAYBOOKS.map((content) => playbookSnapshot('builtin', content));
}

export function resolveBuiltinPlaybook(selection: PlaybookSelection): PlaybookSnapshot | null {
  if (selection.kind === 'draft') return playbookSnapshot('draft', selection.content);
  const { scope, id, hash } = selection.ref;
  if (scope !== 'builtin') return null;
  return builtinPlaybooks().find((item) => item.id === id && item.hash === hash) ?? null;
}
