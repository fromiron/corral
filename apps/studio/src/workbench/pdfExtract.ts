import { TEXT_ATTACHMENT_MAX_BYTES } from '@corral/contracts';

export type PdfRefusal = 'encrypted' | 'no_text' | 'unreadable' | 'too_large' | 'too_long';

export class PdfTextError extends Error {
  readonly reason: PdfRefusal;
  constructor(reason: PdfRefusal) {
    super(`PDF text extraction refused: ${reason}`);
    this.reason = reason;
  }
}

export const PDF_MAX_BYTES = 10 * 1024 * 1024;
const INFLATED_MAX_BYTES = 64 * 1024 * 1024;
const PARSED_MAX_BYTES = 64 * 1024 * 1024;
const EMITTED_MAX_BYTES = 2 * TEXT_ATTACHMENT_MAX_BYTES;
const FORM_DRAWS_MAX = 2_048;
const CMAP_ENTRIES_MAX = 0x20000;
const NESTING_MAX = 64;
const FORM_DEPTH_MAX = 8;
const TJ_WORD_GAP = -180;
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;
const ems = (text: string) => [...text].reduce((sum, ch) => sum + (WIDE.test(ch) ? 1 : 0.5), 0);

class Name {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}
class Bytes {
  readonly bytes: string;
  constructor(bytes: string) {
    this.bytes = bytes;
  }
}
class Ref {
  readonly num: number;
  constructor(num: number) {
    this.num = num;
  }
}
class Op {
  readonly op: string;
  constructor(op: string) {
    this.op = op;
  }
}
const END = Symbol('end');

type Value = number | boolean | null | Name | Bytes | Ref | Value[] | Dict;
type Dict = Map<string, Value>;
type Token = Value | Op | typeof END | undefined;
type Lexer = { src: string; pos: number };
type PdfObject = { value: Value; stream?: string };
type Decoder = (bytes: string) => string;
type Interval = { low: number; high: number };
type CodeRange = Interval & { target: string | string[] };
type CMap = { spaces: Interval[][]; single: Map<number, string>; ranges: CodeRange[] };
type Shown = { text: string; solid: boolean };

interface Doc {
  objects: Map<number, PdfObject>;
  trailers: Dict[];
  inflated: number;
  parsed: number;
  draws: number;
  emitted: number;
  decoded: WeakMap<PdfObject, Promise<string | null>>;
  fonts: WeakMap<Dict, Promise<Decoder>>;
}

function spend(doc: Doc, bytes: number) {
  doc.parsed -= bytes;
  if (doc.parsed < 0) throw new PdfTextError('too_large');
}

function utf8Length(text: string) {
  let bytes = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x80) bytes += code < 0x800 || (code >= 0xd800 && code < 0xe000) ? 1 : 2;
  }
  return bytes;
}

const charKind = new Uint8Array(256);
for (const ch of '\0\t\n\f\r ') charKind[ch.charCodeAt(0)] = 1;
for (const ch of '()<>[]{}/%') charKind[ch.charCodeAt(0)] = 2;
const isSpace = (code: number) => charKind[code] === 1;
const isDelimiter = (code: number) => (charKind[code] ?? 0) > 0;
const ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\r',
  t: '\t',
  b: '\b',
  f: '\f',
  '(': '(',
  ')': ')',
  '\\': '\\',
};
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function binary(bytes: Uint8Array) {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000)
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  return parts.join('');
}

function bytesOf(text: string) {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 255;
  return out;
}

function skip(lx: Lexer) {
  const { src } = lx;
  while (lx.pos < src.length) {
    const code = src.charCodeAt(lx.pos);
    if (code === 37) {
      while (lx.pos < src.length && src[lx.pos] !== '\n' && src[lx.pos] !== '\r') lx.pos++;
    } else if (isSpace(code)) lx.pos++;
    else return;
  }
}

function word(lx: Lexer) {
  const start = lx.pos;
  while (lx.pos < lx.src.length && !isDelimiter(lx.src.charCodeAt(lx.pos))) lx.pos++;
  return lx.src.slice(start, lx.pos);
}

function literal(lx: Lexer) {
  const { src } = lx;
  let depth = 0;
  let out = '';
  lx.pos++;
  while (lx.pos < src.length) {
    const ch = src[lx.pos++] as string;
    if (ch === '\\') {
      const next = src[lx.pos++] ?? '';
      const escaped = ESCAPES[next];
      if (escaped !== undefined) out += escaped;
      else if (next >= '0' && next <= '7') {
        let digits = next;
        while (digits.length < 3 && (src[lx.pos] ?? '') >= '0' && (src[lx.pos] ?? '') <= '7')
          digits += src[lx.pos++];
        out += String.fromCharCode(Number.parseInt(digits, 8) & 255);
      } else if (next === '\r') {
        if (src[lx.pos] === '\n') lx.pos++;
      } else if (next !== '\n') out += next;
    } else if (ch === '(') {
      depth++;
      out += ch;
    } else if (ch === ')') {
      if (depth === 0) return out;
      depth--;
      out += ch;
    } else out += ch;
  }
  return out;
}

function hexString(lx: Lexer) {
  const close = lx.src.indexOf('>', lx.pos);
  const end = close < 0 ? lx.src.length : close;
  const hex = lx.src.slice(lx.pos + 1, end).replace(/[^0-9a-fA-F]/g, '');
  lx.pos = end + 1;
  let out = '';
  for (let i = 0; i < hex.length; i += 2)
    out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16));
  return new Bytes(out);
}

function token(lx: Lexer, refs: boolean, depth = 0): Token {
  if (depth > NESTING_MAX) throw new PdfTextError('unreadable');
  const { src } = lx;
  for (;;) {
    skip(lx);
    if (lx.pos >= src.length) return undefined;
    const ch = src[lx.pos];
    if (ch === '/') {
      lx.pos++;
      return new Name(
        word(lx).replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) =>
          String.fromCharCode(Number.parseInt(hex, 16)),
        ),
      );
    }
    if (ch === '(') return new Bytes(literal(lx));
    if (ch === '[') {
      lx.pos++;
      const items: Value[] = [];
      for (;;) {
        const item = token(lx, refs, depth + 1);
        if (item === undefined || item === END) return items;
        if (!(item instanceof Op)) items.push(item);
      }
    }
    if (ch === '<' && src[lx.pos + 1] === '<') {
      lx.pos += 2;
      const dict: Dict = new Map();
      for (;;) {
        const key = token(lx, refs, depth + 1);
        if (key === undefined || key === END) return dict;
        if (!(key instanceof Name)) continue;
        const value = token(lx, refs, depth + 1);
        if (value === undefined || value === END) return dict;
        if (!(value instanceof Op)) dict.set(key.name, value);
      }
    }
    if (ch === '<') return hexString(lx);
    if (ch === ']' || ch === '>') {
      lx.pos += ch === '>' && src[lx.pos + 1] === '>' ? 2 : 1;
      return END;
    }
    const text = word(lx);
    if (!text) {
      lx.pos++;
      continue;
    }
    if (NUMBER.test(text)) {
      const value = Number(text);
      if (refs && /^\d+$/.test(text)) {
        const save = lx.pos;
        skip(lx);
        const generation = word(lx);
        skip(lx);
        if (
          /^\d+$/.test(generation) &&
          src[lx.pos] === 'R' &&
          (lx.pos + 1 >= src.length || isDelimiter(src.charCodeAt(lx.pos + 1)))
        ) {
          lx.pos++;
          return new Ref(value);
        }
        lx.pos = save;
      }
      return value;
    }
    if (text === 'true') return true;
    if (text === 'false') return false;
    if (text === 'null') return null;
    return new Op(text);
  }
}

const dictOf = (value: Value | undefined) => (value instanceof Map ? value : undefined);
const nameOf = (value: Value | undefined) => (value instanceof Name ? value.name : undefined);

function resolve(doc: Doc, value: Value | undefined, depth = 0): Value | undefined {
  return value instanceof Ref && depth < 16
    ? resolve(doc, doc.objects.get(value.num)?.value, depth + 1)
    : value;
}

const recordOf = (doc: Doc, value: Value | undefined) =>
  value instanceof Ref ? doc.objects.get(value.num) : undefined;

function parseObjects(src: string): Doc {
  const doc: Doc = {
    objects: new Map(),
    trailers: [],
    inflated: INFLATED_MAX_BYTES,
    parsed: PARSED_MAX_BYTES,
    draws: FORM_DRAWS_MAX,
    emitted: EMITTED_MAX_BYTES,
    decoded: new WeakMap(),
    fonts: new WeakMap(),
  };
  const header = /(?<!\d)(\d{1,10})\s+\d{1,10}\s+obj\b/g;
  for (let match = header.exec(src); match; match = header.exec(src)) {
    const lx = { src, pos: header.lastIndex };
    try {
      const value = token(lx, true);
      if (value === undefined || value === END || value instanceof Op) continue;
      const record: PdfObject = { value };
      skip(lx);
      const dict = dictOf(value);
      if (dict && src.startsWith('stream', lx.pos)) {
        let start = lx.pos + 6;
        if (src[start] === '\r') start++;
        if (src[start] === '\n') start++;
        const length = dict.get('Length');
        const after = { src, pos: typeof length === 'number' ? start + length : start };
        skip(after);
        let end = start + (typeof length === 'number' ? length : 0);
        if (typeof length !== 'number' || !src.startsWith('endstream', after.pos)) {
          const found = src.indexOf('endstream', start);
          end = found < 0 ? src.length : found;
          while (end > start && (src[end - 1] === '\n' || src[end - 1] === '\r')) end--;
          after.pos = found < 0 ? src.length : found;
        }
        record.stream = src.slice(start, end);
        lx.pos = after.pos + 9;
        if (nameOf(dict.get('Type')) === 'XRef') doc.trailers.push(dict);
      }
      doc.objects.set(Number(match[1]), record);
    } catch (error) {
      if (!(error instanceof PdfTextError)) throw error;
    } finally {
      header.lastIndex = Math.max(header.lastIndex, lx.pos);
    }
  }
  const trailer = /trailer\s*<</g;
  for (let match = trailer.exec(src); match; match = trailer.exec(src)) {
    const lx = { src, pos: match.index + 7 };
    const dict = dictOf(token(lx, true) as Value);
    if (dict) doc.trailers.push(dict);
    trailer.lastIndex = Math.max(trailer.lastIndex, lx.pos);
  }
  return doc;
}

async function inflate(doc: Doc, data: string) {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  writer.write(bytesOf(data)).catch(() => undefined);
  writer.close().catch(() => undefined);
  const reader = stream.readable.getReader();
  const parts: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      doc.inflated -= value.length;
      if (doc.inflated < 0) {
        await reader.cancel().catch(() => undefined);
        throw new PdfTextError('too_large');
      }
      parts.push(binary(value));
    }
  } catch (error) {
    if (error instanceof PdfTextError) throw error;
  }
  return parts.join('');
}

function decode(doc: Doc, record: PdfObject | undefined): Promise<string | null> {
  if (record?.stream === undefined) return Promise.resolve(null);
  const cached = doc.decoded.get(record);
  if (cached) return cached;
  const pending = (async () => {
    const filter = resolve(doc, dictOf(record.value)?.get('Filter'));
    const filters = Array.isArray(filter) ? filter : filter === undefined ? [] : [filter];
    let data = record.stream ?? '';
    for (const item of filters) {
      const name = nameOf(resolve(doc, item));
      if (name !== 'FlateDecode' && name !== 'Fl') return null;
      data = await inflate(doc, data);
    }
    return data;
  })();
  doc.decoded.set(record, pending);
  return pending;
}

async function expandObjectStreams(doc: Doc) {
  for (const record of [...doc.objects.values()]) {
    const dict = dictOf(record.value);
    if (!dict || nameOf(dict.get('Type')) !== 'ObjStm') continue;
    const data = await decode(doc, record);
    const count = dict.get('N');
    const first = dict.get('First');
    if (data === null || typeof count !== 'number' || typeof first !== 'number') continue;
    const lx = { src: data, pos: 0 };
    const entries: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      const num = token(lx, false);
      const offset = token(lx, false);
      if (typeof num !== 'number' || typeof offset !== 'number') break;
      entries.push([num, offset]);
    }
    const starts = [...new Set(entries.map(([, offset]) => offset))].sort((a, b) => a - b);
    const ends = new Map(starts.map((offset, i) => [offset, starts[i + 1]]));
    const values = new Map<number, Token>();
    for (const [num, offset] of entries) {
      if (doc.objects.has(num)) continue;
      if (!values.has(offset)) {
        const end = ends.get(offset);
        const src = data.slice(first + offset, end === undefined ? data.length : first + end);
        values.set(offset, token({ src, pos: 0 }, true));
      }
      const value = values.get(offset);
      if (value !== undefined && value !== END && !(value instanceof Op))
        doc.objects.set(num, { value });
    }
  }
}

const GLYPHS: Record<string, string> = {
  space: ' ',
  nbspace: ' ',
  exclam: '!',
  quotedbl: '"',
  numbersign: '#',
  dollar: '$',
  percent: '%',
  ampersand: '&',
  quotesingle: "'",
  quoteright: '’',
  quoteleft: '‘',
  quotedblleft: '“',
  quotedblright: '”',
  parenleft: '(',
  parenright: ')',
  asterisk: '*',
  plus: '+',
  comma: ',',
  hyphen: '-',
  minus: '−',
  period: '.',
  slash: '/',
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  colon: ':',
  semicolon: ';',
  less: '<',
  equal: '=',
  greater: '>',
  question: '?',
  at: '@',
  bracketleft: '[',
  backslash: '\\',
  bracketright: ']',
  asciicircum: '^',
  underscore: '_',
  grave: '`',
  braceleft: '{',
  bar: '|',
  braceright: '}',
  asciitilde: '~',
  endash: '–',
  emdash: '—',
  bullet: '•',
  ellipsis: '…',
  dagger: '†',
  daggerdbl: '‡',
  section: '§',
  paragraph: '¶',
  copyright: '©',
  registered: '®',
  trademark: '™',
  degree: '°',
  germandbls: 'ß',
  ae: 'æ',
  AE: 'Æ',
  oe: 'œ',
  OE: 'Œ',
  oslash: 'ø',
  Oslash: 'Ø',
  dotlessi: 'ı',
  fi: 'fi',
  fl: 'fl',
  ff: 'ff',
  ffi: 'ffi',
  ffl: 'ffl',
};
const ACCENTS: Record<string, string> = {
  acute: '́',
  grave: '̀',
  circumflex: '̂',
  dieresis: '̈',
  tilde: '̃',
  ring: '̊',
  cedilla: '̧',
  caron: '̌',
};

function glyph(name: string) {
  const base = name.split('.')[0] ?? '';
  if (base.length === 1) return base;
  const known = GLYPHS[base];
  if (known !== undefined) return known;
  const accented = /^([A-Za-z])(acute|grave|circumflex|dieresis|tilde|ring|cedilla|caron)$/.exec(
    base,
  );
  if (accented) return `${accented[1]}${ACCENTS[accented[2] as string]}`.normalize('NFC');
  if (/^uni([0-9A-Fa-f]{4})+$/.test(base))
    return String.fromCharCode(
      ...(base.slice(3).match(/.{4}/g) ?? []).map((unit) => Number.parseInt(unit, 16)),
    );
  const code = /^u([0-9A-Fa-f]{4,6})$/.exec(base);
  if (code) {
    const point = Number.parseInt(code[1] as string, 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : '';
  }
  return '';
}

const codeOf = (bytes: string) => {
  let code = 0;
  for (let i = 0; i < bytes.length; i++) code = code * 256 + bytes.charCodeAt(i);
  return code;
};

function find<T extends Interval>(sorted: T[], code: number) {
  let found: T | undefined;
  for (let lo = 0, hi = sorted.length - 1; lo <= hi; ) {
    const mid = (lo + hi) >> 1;
    const item = sorted[mid] as T;
    if (item.low <= code) {
      found = item;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found && code <= found.high ? found : undefined;
}

function utf16(bytes: string) {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2)
    out += String.fromCharCode((bytes.charCodeAt(i) << 8) | bytes.charCodeAt(i + 1));
  return out;
}

function parseCMap(text: string): CMap {
  const cmap: CMap = { spaces: [[], [], [], [], []], single: new Map(), ranges: [] };
  const lx = { src: text, pos: 0 };
  const operands: Value[] = [];
  let room = CMAP_ENTRIES_MAX;
  for (let next = token(lx, false); next !== undefined; next = token(lx, false)) {
    if (next === END) continue;
    if (!(next instanceof Op)) {
      operands.push(next);
      continue;
    }
    if (next.op === 'endcodespacerange')
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const low = operands[i];
        const high = operands[i + 1];
        if (low instanceof Bytes && high instanceof Bytes && room-- > 0)
          cmap.spaces[low.bytes.length]?.push({ low: codeOf(low.bytes), high: codeOf(high.bytes) });
      }
    if (next.op === 'endbfchar')
      for (let i = 0; i + 1 < operands.length; i += 2) {
        const source = operands[i];
        const target = operands[i + 1];
        if (!(source instanceof Bytes) || room-- <= 0) continue;
        if (target instanceof Bytes) cmap.single.set(codeOf(source.bytes), utf16(target.bytes));
        else if (target instanceof Name) cmap.single.set(codeOf(source.bytes), glyph(target.name));
      }
    if (next.op === 'endbfrange')
      for (let i = 0; i + 2 < operands.length; i += 3) {
        const low = operands[i];
        const high = operands[i + 1];
        const target = operands[i + 2];
        if (!(low instanceof Bytes) || !(high instanceof Bytes) || room-- <= 0) continue;
        if (target instanceof Bytes)
          cmap.ranges.push({
            low: codeOf(low.bytes),
            high: codeOf(high.bytes),
            target: utf16(target.bytes),
          });
        else if (Array.isArray(target))
          cmap.ranges.push({
            low: codeOf(low.bytes),
            high: codeOf(high.bytes),
            target: target.map((item) => (item instanceof Bytes ? utf16(item.bytes) : '')),
          });
      }
    operands.length = 0;
  }
  for (const sorted of [...cmap.spaces, cmap.ranges]) sorted.sort((a, b) => a.low - b.low);
  return cmap;
}

function lookup(cmap: CMap, code: number) {
  const single = cmap.single.get(code);
  if (single !== undefined) return single;
  const range = find(cmap.ranges, code);
  if (!range) return undefined;
  const offset = code - range.low;
  if (Array.isArray(range.target)) return range.target[offset];
  if (!range.target) return '';
  const last = range.target.charCodeAt(range.target.length - 1);
  return range.target.slice(0, -1) + String.fromCharCode(last + offset);
}

function splitCodes(bytes: string, spaces: Interval[][], fallback: number) {
  const codes: number[] = [];
  for (let i = 0; i < bytes.length; ) {
    let length = 0;
    for (let n = 1, code = 0; n <= 4 && i + n <= bytes.length; n++) {
      code = code * 256 + bytes.charCodeAt(i + n - 1);
      if (find(spaces[n] ?? [], code)) {
        length = n;
        break;
      }
    }
    length ||= Math.min(fallback, bytes.length - i);
    codes.push(codeOf(bytes.slice(i, i + length)));
    i += length;
  }
  return codes;
}

const tableOf = (label: string) => {
  try {
    return [...new TextDecoder(label).decode(Uint8Array.from({ length: 256 }, (_, i) => i))];
  } catch {
    return Array.from({ length: 256 }, (_, i) => String.fromCharCode(i));
  }
};
const WIN_ANSI = tableOf('windows-1252');
let macRoman: string[] | undefined;
const macRomanTable = () => {
  macRoman ??= tableOf('macintosh');
  return macRoman;
};

function simpleTable(doc: Doc, encoding: Value | undefined) {
  const named = nameOf(encoding) ?? nameOf(resolve(doc, dictOf(encoding)?.get('BaseEncoding')));
  const table = [...(named === 'MacRomanEncoding' ? macRomanTable() : WIN_ANSI)];
  const differences = resolve(doc, dictOf(encoding)?.get('Differences'));
  if (Array.isArray(differences)) {
    let code = 0;
    for (const item of differences) {
      if (typeof item === 'number') code = item;
      else if (item instanceof Name && code < 256) table[code++] = glyph(item.name);
    }
  }
  return table;
}

const latin: Decoder = (bytes) => [...bytes].map((ch) => WIN_ANSI[ch.charCodeAt(0)]).join('');

function decoderFor(doc: Doc, value: Value | undefined): Promise<Decoder> {
  const font = dictOf(resolve(doc, value));
  if (!font) return Promise.resolve(latin);
  const cached = doc.fonts.get(font);
  if (cached) return cached;
  const pending = (async (): Promise<Decoder> => {
    const text = await decode(doc, recordOf(doc, font.get('ToUnicode')));
    if (text !== null) spend(doc, text.length);
    const cmap = text === null ? undefined : parseCMap(text);
    const encoding = resolve(doc, font.get('Encoding'));
    if (nameOf(resolve(doc, font.get('Subtype'))) === 'Type0') {
      const unicode = /UCS2|UTF16/.test(nameOf(encoding) ?? '');
      return (bytes) =>
        splitCodes(bytes, cmap?.spaces ?? [], 2)
          .map((code) => (cmap && lookup(cmap, code)) ?? (unicode ? String.fromCharCode(code) : ''))
          .join('');
    }
    const table = simpleTable(doc, encoding);
    return (bytes) =>
      splitCodes(bytes, cmap?.spaces ?? [], 1)
        .map((code) => (cmap && lookup(cmap, code)) ?? table[code] ?? '')
        .join('');
  })();
  doc.fonts.set(font, pending);
  return pending;
}

function skipInlineImage(lx: Lexer) {
  const { src } = lx;
  for (let at = lx.pos + 1; ; ) {
    const found = src.indexOf('EI', at);
    if (found < 0) {
      lx.pos = src.length;
      return;
    }
    const after = found + 2 < src.length ? src.charCodeAt(found + 2) : 32;
    if (isSpace(src.charCodeAt(found - 1)) && isSpace(after)) {
      lx.pos = found + 2;
      return;
    }
    at = found + 2;
  }
}

async function contentText(
  doc: Doc,
  content: string,
  resources: Dict | undefined,
  path: Set<PdfObject>,
): Promise<Shown> {
  const lx = { src: content, pos: 0 };
  const fonts = dictOf(resolve(doc, resources?.get('Font')));
  const forms = dictOf(resolve(doc, resources?.get('XObject')));
  const operands: Value[] = [];
  const parts: string[] = [];
  let last = '';
  let solid = false;
  let decoder = latin;
  let size = 1;
  let leading = 0;
  let line = [1, 0, 0, 1, 0, 0];
  let shown = false;
  let moved = true;
  let gap = false;
  let run = { x: 0, y: 0, ems: 0 };
  const append = (text: string) => {
    parts.push(text);
    last = text.at(-1) ?? last;
  };
  const emit = (text: string) => {
    if (!text) return;
    doc.emitted -= utf8Length(text);
    if (doc.emitted < 0) throw new PdfTextError('too_long');
    solid ||= /\S/.test(text);
    append(text);
  };
  const newline = () => {
    gap = false;
    if (last && last !== '\n') emit('\n');
  };
  const space = () => {
    gap = last !== '' && !/\s/.test(last);
  };
  const at = (index: number) => line[index] ?? 0;
  const moveTo = (next: number[]) => {
    line = next;
    moved = true;
    if (!shown) return;
    const height = Math.abs(size) * (Math.hypot(at(2), at(3)) || 1);
    const width = Math.abs(size) * (Math.hypot(at(0), at(1)) || 1);
    if (Math.abs(at(5) - run.y) > height * 0.5) newline();
    else if (at(4) - run.x > (run.ems + 0.2) * width) space();
  };
  const translate = (tx: number, ty: number) => [
    at(0),
    at(1),
    at(2),
    at(3),
    tx * at(0) + ty * at(2) + at(4),
    tx * at(1) + ty * at(3) + at(5),
  ];
  const show = (value: Value | undefined) => {
    if (!(value instanceof Bytes)) return;
    const text = decoder(value.bytes);
    if (moved) {
      run = { x: at(4), y: at(5), ems: 0 };
      moved = false;
    }
    if (gap && text && !/^\s/.test(text)) emit(' ');
    gap &&= !text;
    emit(text);
    run.ems += ems(text);
    shown ||= text.length > 0;
  };
  const numbers = (count: number) =>
    operands.slice(-count).map((value) => (typeof value === 'number' ? value : 0));
  for (let next = token(lx, false); next !== undefined; next = token(lx, false)) {
    if (next === END) continue;
    if (!(next instanceof Op)) {
      operands.push(next);
      continue;
    }
    switch (next.op) {
      case 'BT':
        line = [1, 0, 0, 1, 0, 0];
        moved = true;
        break;
      case 'Tf': {
        const fontSize = operands.at(-1);
        if (typeof fontSize === 'number') size = fontSize;
        const fontName = nameOf(operands.at(-2));
        decoder = await decoderFor(doc, fontName === undefined ? undefined : fonts?.get(fontName));
        break;
      }
      case 'TL':
        [leading = leading] = numbers(1);
        break;
      case 'Tm':
        if (operands.length >= 6) moveTo(numbers(6));
        break;
      case 'Td':
      case 'TD': {
        const [tx = 0, ty = 0] = numbers(2);
        if (next.op === 'TD') leading = -ty;
        moveTo(translate(tx, ty));
        break;
      }
      case 'T*':
        newline();
        moveTo(translate(0, -leading));
        break;
      case 'Tj':
        show(operands.at(-1));
        break;
      case "'":
      case '"':
        newline();
        moveTo(translate(0, -leading));
        show(operands.at(-1));
        break;
      case 'TJ': {
        const items = operands.at(-1);
        if (Array.isArray(items))
          for (const item of items) {
            if (typeof item === 'number') {
              if (item < TJ_WORD_GAP && shown) space();
            } else show(item);
          }
        break;
      }
      case 'Do': {
        const name = nameOf(operands.at(-1));
        const form = recordOf(doc, name === undefined ? undefined : forms?.get(name));
        const dict = dictOf(form?.value);
        if (
          !form ||
          !dict ||
          path.has(form) ||
          path.size >= FORM_DEPTH_MAX ||
          nameOf(resolve(doc, dict.get('Subtype'))) !== 'Form'
        )
          break;
        const data = await decode(doc, form);
        if (data === null) break;
        if (--doc.draws < 0) throw new PdfTextError('too_large');
        spend(doc, data.length);
        path.add(form);
        const inner = await contentText(
          doc,
          data,
          dictOf(resolve(doc, dict.get('Resources'))) ?? resources,
          path,
        );
        path.delete(form);
        if (inner.solid) {
          newline();
          append(inner.text);
          solid = true;
          newline();
          shown = true;
          moved = true;
        }
        break;
      }
      case 'ID':
        skipInlineImage(lx);
        break;
    }
    operands.length = 0;
  }
  return { text: parts.join(''), solid };
}

function pageList(doc: Doc) {
  const pages: { page: Dict; resources: Dict | undefined }[] = [];
  const visited = new Set<Dict>();
  const walk = (node: Dict | undefined, inherited: Dict | undefined, depth: number) => {
    if (!node || visited.has(node) || depth > 32) return;
    visited.add(node);
    const resources = dictOf(resolve(doc, node.get('Resources'))) ?? inherited;
    const kids = resolve(doc, node.get('Kids'));
    if (nameOf(node.get('Type')) !== 'Page' && Array.isArray(kids))
      for (const kid of kids) walk(dictOf(resolve(doc, kid)), resources, depth + 1);
    else pages.push({ page: node, resources });
  };
  const catalogs = [
    ...doc.trailers.map((trailer) => dictOf(resolve(doc, trailer.get('Root')))).reverse(),
    ...[...doc.objects.values()]
      .map((record) => dictOf(record.value))
      .filter((dict) => nameOf(dict?.get('Type')) === 'Catalog'),
  ];
  const root = catalogs.find((catalog) => dictOf(resolve(doc, catalog?.get('Pages'))));
  walk(dictOf(resolve(doc, root?.get('Pages'))), undefined, 0);
  if (pages.length) return pages;
  return [...doc.objects.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, record]) => dictOf(record.value))
    .filter((dict): dict is Dict => nameOf(dict?.get('Type')) === 'Page')
    .map((page) => ({ page, resources: dictOf(resolve(doc, page.get('Resources'))) }));
}

function cleaned(text: string) {
  return text
    .replace(/\p{Cc}|\uFEFF/gu, (ch) => (ch === '\n' || ch === '\t' || ch === '\r' ? ch : ''))
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function pdfText(bytes: Uint8Array): Promise<string> {
  if (bytes.length > PDF_MAX_BYTES) throw new PdfTextError('too_large');
  const src = binary(bytes);
  const start = src.indexOf('%PDF-');
  if (start < 0 || start > 1024) throw new PdfTextError('unreadable');
  const doc = parseObjects(src);
  if (doc.trailers.some((trailer) => trailer.has('Encrypt'))) throw new PdfTextError('encrypted');
  await expandObjectStreams(doc);
  const texts: string[] = [];
  for (const { page, resources } of pageList(doc)) {
    const contents = resolve(doc, page.get('Contents'));
    const parts = Array.isArray(contents) ? contents : [page.get('Contents')];
    const streams: string[] = [];
    for (const part of parts) {
      const data = await decode(doc, recordOf(doc, part));
      if (data === null) continue;
      spend(doc, data.length + 1);
      streams.push(data);
    }
    const shown = await contentText(doc, streams.join('\n'), resources, new Set());
    if (shown.solid) texts.push(shown.text);
  }
  const text = cleaned(texts.join('\n\n'));
  if (!/[\p{L}\p{N}]/u.test(text)) throw new PdfTextError('no_text');
  return text;
}
