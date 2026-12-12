import { LspRange, type LspReport } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import {
  type DocumentSymbol,
  type Position,
  type Range,
  type SymbolInformation,
  SymbolKind,
} from 'vscode-languageserver-protocol/node';
import { redactToolText } from './check-output.ts';

type ServerSymbol = DocumentSymbol | SymbolInformation;
export interface OutlineEntry {
  name: string;
  kind: number;
  range: Range;
  selection: Range;
  container?: string;
}

const kinds = new Map<number, string>(Object.entries(SymbolKind).map(([name, id]) => [id, name]));

export function documentSymbols(items: ServerSymbol[] | null, uri: string, query?: string) {
  const symbols: OutlineEntry[] = [];
  const needle = query?.toLowerCase();
  const levels: { items: ServerSymbol[]; index: number; parent?: string }[] = [
    { items: items ?? [], index: 0 },
  ];
  while (levels.length) {
    const level = levels.at(-1);
    if (!level) break;
    if (!Array.isArray(level.items))
      throw new ToolRefusal('SCHEMA_INVALID', 'invalid document symbols');
    if (level.index >= level.items.length) {
      levels.pop();
      continue;
    }
    const entry = level.items[level.index++];
    if (!entry || typeof entry.name !== 'string' || !Number.isInteger(entry.kind))
      throw new ToolRefusal('SCHEMA_INVALID', 'invalid document symbol');
    const flat = 'location' in entry;
    if (flat && entry.location?.uri !== uri)
      throw new ToolRefusal('CAPABILITY_DENIED', 'symbol is outside the requested document');
    if (!flat && entry.children)
      levels.push({ items: entry.children, index: 0, parent: entry.name });
    if (needle && !entry.name.toLowerCase().includes(needle)) continue;
    if (symbols.length === 48) return { symbols, truncated: true };
    const container = flat ? entry.containerName : level.parent;
    symbols.push({
      name: entry.name,
      kind: entry.kind,
      range: flat ? entry.location.range : entry.range,
      selection: flat ? entry.location.range : entry.selectionRange,
      ...(container ? { container } : {}),
    });
  }
  return { symbols, truncated: false };
}

type Symbols = Extract<LspReport['result'], { kind: 'symbols' }>['symbols'];
export function symbolRanges(items: OutlineEntry[], text: string, root: string): Symbols {
  if (!items.length) return [];
  const starts = [0],
    ends: number[] = [];
  for (const match of text.matchAll(/\r\n|\n|\r/g)) {
    ends.push(match.index);
    starts.push(match.index + match[0].length);
  }
  ends.push(text.length);
  const position = (value: Position) => {
    const start = starts[value.line],
      end = ends[value.line];
    if (start === undefined || end === undefined)
      throw new ToolRefusal('SCHEMA_INVALID', 'symbol is outside the document');
    const index = Math.min(start + value.character, end);
    if (index > 0 && (text.codePointAt(index - 1) ?? 0) > 0xffff)
      throw new ToolRefusal('SCHEMA_INVALID', 'symbol splits a Unicode character');
    return index;
  };
  const clean = (name: string) => redactToolText(name, [root]).slice(0, 200);
  const ranges = items.map((item) => {
    const range = LspRange.parse(item.range),
      selection = LspRange.parse(item.selection);
    const start = position(range.start),
      end = position(range.end),
      focus = position(selection.start);
    if (focus < start || position(selection.end) > end)
      throw new ToolRefusal('SCHEMA_INVALID', 'symbol selection outside declared range');
    return {
      name: clean(item.name),
      kind: kinds.get(item.kind) ?? 'Symbol',
      ...(item.container ? { container: clean(item.container) } : {}),
      position: {
        line: selection.start.line,
        character: focus - (starts[selection.start.line] ?? 0),
      },
      start,
      end,
    };
  });
  const offsets = new Map<number, number>();
  let cursor = text.startsWith('\ufeff') ? 1 : 0,
    count = 0;
  for (const target of ranges.flatMap((r) => [r.start, r.end]).sort((a, b) => a - b)) {
    while (cursor < target) {
      cursor += (text.codePointAt(cursor) ?? 0) > 0xffff ? 2 : 1;
      count++;
    }
    offsets.set(target, count);
  }
  return ranges.map(({ start, end, ...item }) => ({
    ...item,
    offset: offsets.get(start) ?? 0,
    endOffset: offsets.get(end) ?? 0,
  }));
}
