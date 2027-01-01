import type { BriefPlan, ShowScreensArgs } from '@corral/contracts';

type Section = BriefPlan['sections'][number];
export type BriefCell = { id: string; column: [number, number]; row: [number, number] };

export function briefGrid({ grid, blocks }: Section): { columns: number; cells: BriefCell[] } {
  const rows = (grid ?? []).map((row) => row.trim().split(/ +/));
  const columns = rows[0]?.length ?? 1;
  if (columns > 12 || rows.some((row) => row.length !== columns))
    throw new Error('Give every grid row the same number of columns, 12 at most.');
  const cells = new Map<string, BriefCell>();
  for (const [y, row] of rows.entries())
    for (const [x, id] of row.entries()) {
      if (id === '.') continue;
      if (!blocks.some((block) => block.id === id))
        throw new Error(`The grid names ${id}, which is not a block of its section.`);
      const cell = cells.get(id) ?? { id, column: [x, x], row: [y, y] };
      cell.column = [Math.min(cell.column[0], x), Math.max(cell.column[1], x)];
      cell.row = [Math.min(cell.row[0], y), Math.max(cell.row[1], y)];
      cells.set(id, cell);
    }
  for (const { id, column, row } of cells.values())
    if (
      rows
        .slice(row[0], row[1] + 1)
        .some((r) => r.slice(column[0], column[1] + 1).some((name) => name !== id))
    )
      throw new Error(`The grid cells of ${id} do not form one rectangle.`);
  const spare = new Set(
    blocks.flatMap((block) => (block.kind === 'screen' && block.fallback ? [block.fallback] : [])),
  );
  let next = rows.length;
  for (const { id } of blocks)
    if (!cells.has(id) && !spare.has(id))
      cells.set(id, { id, column: [0, columns - 1], row: [next, next++] });
  return { columns, cells: [...cells.values()] };
}

export function briefIssue({ brief, screens }: ShowScreensArgs) {
  for (const section of brief?.sections ?? []) {
    const blocks = new Map(section.blocks.map((block) => [block.id, block]));
    if (blocks.size !== section.blocks.length) return 'Block ids repeat within a section.';
    for (const block of section.blocks) {
      if (block.kind === 'values' && block.rows.some((row) => !row.before && !row.after))
        return `Give each row of ${block.id} a before or an after value.`;
      if (block.kind !== 'screen') continue;
      if (block.screen > (screens?.length ?? 0))
        return `${block.id} refers to screen ${block.screen}, which this report does not propose.`;
      const fallback = block.fallback && blocks.get(block.fallback);
      if (block.fallback && (!fallback || fallback.kind === 'screen'))
        return `The fallback of ${block.id} must name another block of its section that is not a screen.`;
    }
    try {
      if (!briefGrid(section).cells.length) return 'A section shows no block.';
    } catch (error) {
      return error instanceof Error ? error.message : 'The grid cannot be used.';
    }
  }
}
