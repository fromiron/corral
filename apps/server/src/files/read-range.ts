import { ToolRefusal } from '@corral/core';

export function firstMatch(text: string, folded: string, index: number) {
  let units = 0,
    offset = 0,
    line = 1;
  const expanded = folded.length !== text.length;
  for (const point of text) {
    units += expanded ? point.toLowerCase().length : point.length;
    if (units > index) break;
    offset++;
    if (point === '\n') line++;
  }
  return { line, offset };
}

export function characterPage(text: string, offset: number, limit: number) {
  if (!/[\u{10000}-\u{10ffff}]/u.test(text)) {
    return { start: offset, end: Math.min(text.length, offset + limit), total: text.length };
  }
  let start = text.length,
    end = text.length,
    total = 0;
  for (let index = 0; index < text.length; total++) {
    if (total === offset) start = index;
    if (total === offset + limit) end = index;
    index += (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
  }
  return { start, end, total };
}

export function piLineRange(text: string, offset: number, limit: number) {
  if (!Number.isSafeInteger(offset) || offset < 1 || !Number.isSafeInteger(limit) || limit < 1)
    throw new ToolRefusal('SCHEMA_INVALID', 'read offset and limit must be positive line counts');
  let start = 0;
  for (let i = 1; i < offset; i++) {
    const next = text.indexOf('\n', start);
    if (next < 0)
      throw new ToolRefusal('SCHEMA_INVALID', 'read offset is beyond the end of the file');
    start = next + 1;
  }
  let end = start,
    shownEnd = start,
    count = 0,
    bytes = 0;
  for (let i = 0; i < Math.min(2000, limit) && end < text.length; i++) {
    const next = text.indexOf('\n', end);
    bytes += Buffer.byteLength(text.slice(end, next < 0 ? text.length : next)) + (i ? 1 : 0);
    if (bytes > 50 * 1024) {
      if (!i)
        throw new ToolRefusal('LIMIT_REACHED', 'the requested line exceeds the read size limit');
      break;
    }
    shownEnd = next < 0 ? text.length : next;
    end = next < 0 ? text.length : next + 1;
    count++;
  }
  let totalLines = 1;
  for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', newline + 1))
    totalLines++;
  if (
    end === text.length &&
    offset + count <= totalLines &&
    count < Math.min(limit, 2000) &&
    bytes < 50 * 1024
  ) {
    shownEnd = end;
    count++;
  }
  const endLine = offset + count - 1;
  const truncated = endLine < totalLines;
  return {
    start,
    end,
    readPage: {
      text: text.slice(start, shownEnd),
      startLine: offset,
      endLine,
      totalLines,
      truncated,
      ...(truncated ? { nextOffset: endLine + 1 } : {}),
    },
  };
}
