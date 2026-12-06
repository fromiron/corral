import type { SharedConfigStatus, SharedItem } from '@corral/contracts';

export type SharedKind = 'crews' | 'skills' | 'checks' | 'scenarios';
export const SHARED_KINDS: readonly SharedKind[] = ['crews', 'skills', 'checks', 'scenarios'];

const ITEM_KIND: Record<SharedItem['kind'], SharedKind> = {
  crew: 'crews',
  skill: 'skills',
  check: 'checks',
  scenario: 'scenarios',
};

export function kindOfPath(path: string): SharedKind | null {
  if (path.startsWith('crews/')) return 'crews';
  if (path.startsWith('skills/')) return 'skills';
  if (path === 'checks.json') return 'checks';
  if (path === 'scenarios.json') return 'scenarios';
  return null;
}

export function kindOf(kind: string, path: string): SharedKind | null {
  return kind in ITEM_KIND ? ITEM_KIND[kind as SharedItem['kind']] : kindOfPath(path);
}

export function itemKey(item: SharedItem): string {
  if (item.kind === 'check') return `check:${item.definition.id}`;
  if (item.kind === 'scenario') return `scenario:${item.definition.scenarioId}`;
  return `${item.kind}:${item.path}`;
}

export function itemName(item: SharedItem): string {
  switch (item.kind) {
    case 'crew':
      return item.definition.name;
    case 'skill':
      return item.name;
    case 'check':
      return item.definition.name;
    case 'scenario':
      return item.definition.name;
  }
}

export function itemText(item: SharedItem): string {
  return item.kind === 'skill' ? item.content : JSON.stringify(item.definition, null, 2);
}

export function itemCommand(item: SharedItem): string | null {
  if (item.kind === 'check') return item.definition.argv.join(' ');
  if (item.kind === 'scenario')
    return `${item.definition.serviceCommandId} ${item.definition.route}`;
  return null;
}

export type ItemChange = 'added' | 'changed' | null;

export function changeOf(status: SharedConfigStatus, item: SharedItem): ItemChange {
  if (status.state !== 'changed') return null;
  const before = status.trustedItems.find((other) => itemKey(other) === itemKey(item));
  if (!before) return 'added';
  return itemText(before) === itemText(item) ? null : 'changed';
}

export function shownItems(status: SharedConfigStatus): SharedItem[] {
  return status.state === 'unreadable' ? status.trustedItems : status.items;
}

export function removedItems(status: SharedConfigStatus): SharedItem[] {
  if (status.state !== 'changed') return [];
  const now = new Set(status.items.map(itemKey));
  return status.trustedItems.filter((item) => !now.has(itemKey(item)));
}
