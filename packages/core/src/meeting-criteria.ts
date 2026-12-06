import type { MeetingHandoffOrigin } from '@corral/contracts';

export type CriteriaItemMap = NonNullable<MeetingHandoffOrigin['criteriaItemMap']>;
export function revisedMeetingCriteria(
  previous: CriteriaItemMap,
  before: readonly string[],
  after: readonly string[],
  itemIds?: readonly (string | null)[],
): CriteriaItemMap | null {
  if (itemIds) {
    const claimed = itemIds.filter((id): id is string => id !== null);
    if (
      itemIds.length !== after.length ||
      new Set(claimed).size !== claimed.length ||
      claimed.some((id) => !previous.some((m) => m.itemId === id))
    )
      return null;
    return itemIds.flatMap((id, i) => {
      const item = previous.find((m) => m.itemId === id);
      return item ? [{ ...item, position: i + 1 }] : [];
    });
  }
  if (before.length === after.length && before.every((line, i) => line === after[i]))
    return previous;
  return previous.flatMap((item) => {
    const text = before[item.position - 1];
    if (text === undefined || before.indexOf(text) !== before.lastIndexOf(text)) return [];
    const i = after.indexOf(text);
    return i >= 0 && i === after.lastIndexOf(text) ? [{ ...item, position: i + 1 }] : [];
  });
}
