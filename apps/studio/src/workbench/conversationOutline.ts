import type { BranchDraftTurn } from '@corral/contracts';
import type { SessionEntry } from '@corral/core';
import { inConversation } from './session/entryMeta.ts';

export type OutlineKind = 'question' | 'dissent' | 'decision' | 'handoff';

export interface OutlineItem {
  id: string;
  text: string;
  kind?: OutlineKind;
  row?: string | null;
  part?: string;
  note?: string;
}

export interface OutlineExtra {
  rail?: boolean;
  onOpen?(): void;
  onElsewhere(id: string): void;
  onRetryHandoffs?: (() => void) | undefined;
}

export const outlineRow = (item: OutlineItem) => (item.row === undefined ? item.id : item.row);

const MAX_TICKS = 24;
export const RAIL_FROM = 5;

export function outlineTicks(count: number) {
  const ticks = Math.min(count, MAX_TICKS);
  return Array.from({ length: ticks }, (_, index) => ({
    start: Math.floor((index * count) / ticks),
    end: Math.floor(((index + 1) * count) / ticks),
  }));
}

export const firstLine = (text: string) =>
  text.trimStart().split('\n', 1)[0]?.replace(/\s+/g, ' ').trim().slice(0, 300) ?? '';

export const branchRow = (runId: string) => `branch:${runId}`;

export function outlineItems({
  turns,
  entries,
  runOnly,
}: {
  turns: readonly Pick<BranchDraftTurn, 'runId' | 'request'>[];
  entries: readonly SessionEntry[];
  runOnly: ReadonlySet<string>;
}): OutlineItem[] {
  return [
    ...turns.map((turn) => ({ id: branchRow(turn.runId), text: firstLine(turn.request) })),
    ...entries
      .filter((entry) => inConversation(entry) && !runOnly.has(entry.entryId))
      .map((entry) => ({ id: entry.entryId, text: firstLine(entry.text) })),
  ];
}

export function outlineCurrent(
  items: readonly OutlineItem[],
  rows: readonly string[],
  row: string | null,
): string | null {
  const at = row === null ? -1 : rows.indexOf(row);
  if (at < 0) return null;
  const listed = new Set(items.map(outlineRow));
  const here = rows.slice(0, at + 1).findLast((id) => listed.has(id));
  return items.find((item) => here !== undefined && outlineRow(item) === here)?.id ?? null;
}
