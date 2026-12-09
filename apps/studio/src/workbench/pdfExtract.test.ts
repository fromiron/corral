import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDF_MAX_BYTES, PdfTextError, pdfText } from './pdfExtract.ts';

type PdfPart = { dict: string; stream?: string | Buffer } | null;

/** A PDF with a classic cross-reference table; object N is parts[N - 1], null when it lives in an object stream. */
function pdf(parts: PdfPart[], trailer = '/Root 1 0 R') {
  const head = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1');
  const chunks: Buffer[] = [head];
  const offsets: (number | null)[] = [];
  let size = head.length;
  const push = (chunk: Buffer) => {
    chunks.push(chunk);
    size += chunk.length;
  };
  parts.forEach((part, index) => {
    if (!part) {
      offsets.push(null);
      return;
    }
    offsets.push(size);
    const stream =
      part.stream === undefined
        ? undefined
        : Buffer.isBuffer(part.stream)
          ? part.stream
          : Buffer.from(part.stream, 'latin1');
    const dict = stream ? part.dict.replace(/>>\s*$/, ` /Length ${stream.length} >>`) : part.dict;
    push(Buffer.from(`${index + 1} 0 obj\n${dict}\n`, 'latin1'));
    if (stream) {
      push(Buffer.from('stream\r\n', 'latin1'));
      push(stream);
      push(Buffer.from('\nendstream\n', 'latin1'));
    }
    push(Buffer.from('endobj\n', 'latin1'));
  });
  const xref = size;
  const entries = offsets
    .map((offset) =>
      offset === null ? '0000000000 00000 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`,
    )
    .join('');
  push(
    Buffer.from(
      `xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${parts.length + 1} ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`,
      'latin1',
    ),
  );
  return new Uint8Array(Buffer.concat(chunks));
}

const flate = (text: string | Buffer) =>
  deflateSync(typeof text === 'string' ? Buffer.from(text, 'latin1') : text);

async function refusal(bytes: Uint8Array) {
  const error = await pdfText(bytes).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(PdfTextError);
  return (error as PdfTextError).reason;
}

const HELVETICA =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

/** One page whose content stream is `content`, with Helvetica as /F1. */
const onePage = (content: PdfPart, font = HELVETICA, trailer?: string) =>
  pdf(
    [
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> >>',
      },
      content,
      { dict: font },
      {
        dict: '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 >>',
        stream: '\x80',
      },
    ],
    trailer,
  );

describe('PDF text extraction', () => {
  it('reads an uncompressed page through inherited resources, escapes and line moves', async () => {
    const text = await pdfText(
      pdf([
        { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
        {
          dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 5 0 R >> >> >>',
        },
        { dict: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>' },
        {
          dict: '<< >>',
          stream:
            'BT /F1 12 Tf 72 720 Td (Hello, PDF world!) Tj 0 -14 Td [(Second) -333 (line \\(escaped\\))] TJ T* (caf\\351) Tj ET',
        },
        { dict: HELVETICA },
      ]),
    );
    expect(text).toBe('Hello, PDF world!\nSecond line (escaped)\ncafé');
  });

  it('reads compressed pages in page-tree order through ToUnicode maps, object streams and forms', async () => {
    const cmap = flate(
      [
        '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
        '1 begincodespacerange <0000> <FFFF> endcodespacerange',
        '5 beginbfchar <0010> <C548> <0011> <B155> <0012> <D558> <0013> <C138> <0014> <C694> endbfchar',
        '2 beginbfrange <0020> <0039> <0041> <0040> <0041> [<0031> <0032>] endbfrange',
        'endcmap CMapName currentdict /CMap defineresource pop end end',
      ].join('\n'),
    );
    const type0 =
      '<< /Type /Font /Subtype /Type0 /BaseFont /Noto /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 10 0 R >>';
    const cidFont =
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Noto /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> >>';
    const header = `8 0 9 ${type0.length + 1} `;
    const text = await pdfText(
      pdf([
        { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
        { dict: '<< /Type /Pages /Kids [11 0 R] /Count 2 >>' },
        {
          dict: '<< /Type /Page /Parent 11 0 R /Contents 5 0 R /Resources << /Font << /F1 8 0 R >> >> >>',
        },
        {
          dict: '<< /Type /Page /Parent 11 0 R /Contents [6 0 R] /Resources << /Font << /F1 8 0 R >> /XObject << /Fm1 7 0 R >> >> >>',
        },
        {
          dict: '<< /Filter /FlateDecode >>',
          stream: flate(
            'BT /F1 1 Tf 12 0 0 12 72 720 Tm <00100011001200130014> Tj 12 0 0 12 72 700 Tm [<0020> -50 <0021>] TJ ET',
          ),
        },
        {
          dict: '<< /Filter [/FlateDecode] >>',
          stream: flate('q /Fm1 Do Q BT /F1 12 Tf 72 600 Td <00400041> Tj ET'),
        },
        {
          dict: '<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode >>',
          stream: flate('BT /F1 12 Tf 0 0 Td <0025002E0031002C> Tj ET'),
        },
        null,
        null,
        { dict: '<< /Filter /FlateDecode >>', stream: cmap },
        { dict: '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R 4 0 R] /Count 2 >>' },
        {
          dict: `<< /Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode >>`,
          stream: flate(`${header}${type0} ${cidFont}`),
        },
      ]),
    );
    expect(text).toBe('안녕하세요\nAB\n\nFORM\n12');
  });

  it('maps glyph names of a Differences encoding', async () => {
    const text = await pdfText(
      onePage(
        { dict: '<< >>', stream: 'BT /F1 10 Tf 0 0 Td (\\001t\\002x \\003 \\004) Tj ET' },
        '<< /Type /Font /Subtype /Type1 /BaseFont /Custom /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [1 /eacute /fi /uni00E0 /quoteright] >> >>',
      ),
    );
    expect(text).toBe('étfix à ’');
  });

  it('refuses an encrypted document before reading any page', async () => {
    expect(
      await refusal(
        onePage(
          { dict: '<< >>', stream: 'BT /F1 12 Tf (scrambled) Tj ET' },
          HELVETICA,
          '/Root 1 0 R /Encrypt << /Filter /Standard /V 2 /R 3 >>',
        ),
      ),
    ).toBe('encrypted');
  });

  it('refuses a page that only draws an image', async () => {
    expect(
      await refusal(
        onePage({
          dict: '<< /Filter /FlateDecode >>',
          stream: flate('q 612 0 0 792 0 0 cm /Im1 Do Q BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI'),
        }),
      ),
    ).toBe('no_text');
  });

  it('refuses a file that is not a PDF, one over the size limit and a decompression bomb', async () => {
    expect(await refusal(new TextEncoder().encode('Just a note.'))).toBe('unreadable');
    expect(await refusal(new Uint8Array(PDF_MAX_BYTES + 1))).toBe('too_large');
    expect(
      await refusal(
        onePage({
          dict: '<< /Filter /FlateDecode >>',
          stream: flate(Buffer.alloc(65 * 1024 * 1024, 32)),
        }),
      ),
    ).toBe('too_large');
  });
});

/** `bytes` with `junk` right after the header, where a scan for object headers meets it first. */
const withJunk = (bytes: Uint8Array, junk: string) =>
  new Uint8Array(
    Buffer.concat([bytes.subarray(0, 16), Buffer.from(junk, 'latin1'), bytes.subarray(16)]),
  );

const hello = () => onePage({ dict: '<< >>', stream: 'BT /F1 12 Tf 72 720 Td (Hello) Tj ET' });

async function timed(bytes: Uint8Array) {
  const started = performance.now();
  const outcome = await pdfText(bytes).then(
    (text) => ({ text }),
    (error: unknown) => ({ refused: error instanceof PdfTextError ? error.reason : String(error) }),
  );
  return { ...outcome, fast: performance.now() - started < 5_000 };
}

describe('PDF text extraction on hostile files', () => {
  it('stops a form drawn twelve times on each of eight nested levels', async () => {
    const forms = Array.from({ length: 8 }, (_, level) => ({
      dict: `<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Resources << /Font << /F1 5 0 R >> /XObject << /X ${7 + level} 0 R >> >> >>`,
      stream: level === 7 ? 'BT /F1 12 Tf (laugh) Tj ET' : '/X Do '.repeat(12),
    }));
    const bytes = pdf([
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /X 6 0 R >> >> >>',
      },
      { dict: '<< >>', stream: '/X Do '.repeat(12) },
      { dict: HELVETICA },
      ...forms,
    ]);
    expect(await timed(bytes)).toEqual({ refused: 'too_large', fast: true });
  });

  it('stops a 200,000-item TJ array once its text runs past the attachment limit', async () => {
    const bytes = onePage({
      dict: '<< /Filter /FlateDecode >>',
      stream: flate(`BT /F1 12 Tf 0 0 Td [${'(a) -200 '.repeat(200_000)}] TJ ET`),
    });
    expect(await timed(bytes)).toEqual({ refused: 'too_long', fast: true });
  });

  it('reads past an 80 KB run of digits and a 720 KB comment line of fake object headers', async () => {
    expect(await timed(withJunk(hello(), `${'1'.repeat(80_000)}\n`))).toEqual({
      text: 'Hello',
      fast: true,
    });
    expect(
      await timed(withJunk(hello(), `99 0 obj${' % 99 0 obj'.repeat(72_000)}\nendobj\n`)),
    ).toEqual({ text: 'Hello', fast: true });
  });

  it('looks 200,000 codes up in a ToUnicode map of 8,000 ranges', async () => {
    const hex = (code: number) => code.toString(16).padStart(4, '0');
    const ranges = Array.from(
      { length: 8_000 },
      (_, i) => `<${hex(i * 8)}> <${hex(i * 8 + 7)}> <${i === 7_999 ? '' : '0041'}>`,
    );
    const blocks = Array.from(
      { length: 80 },
      (_, i) => `100 beginbfrange\n${ranges.slice(i * 100, i * 100 + 100).join('\n')}\nendbfrange`,
    );
    const cmap = `begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange\n${blocks.join('\n')}\nendcmap`;
    const shown = `${hex(7_999 * 8).repeat(200_000)}${hex(0)}${hex(4_000 * 8 + 2)}${hex(7_998 * 8 + 7)}`;
    const bytes = pdf([
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      },
      { dict: '<< /Filter /FlateDecode >>', stream: flate(`BT /F1 12 Tf <${shown}> Tj ET`) },
      {
        dict: '<< /Type /Font /Subtype /Type0 /BaseFont /Noto /Encoding /Identity-H /ToUnicode 6 0 R >>',
      },
      { dict: '<< /Filter /FlateDecode >>', stream: flate(cmap) },
    ]);
    expect(await timed(bytes)).toEqual({ text: 'ACH', fast: true });
  });

  it('stops a page that lists one large content stream 100,000 times', async () => {
    const bytes = pdf([
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: `<< /Type /Page /Parent 2 0 R /Contents [${'4 0 R '.repeat(100_000)}] /Resources << /Font << /F1 5 0 R >> >> >>`,
      },
      {
        dict: '<< /Filter /FlateDecode >>',
        stream: flate(`BT /F1 12 Tf (x) Tj ET ${' '.repeat(1024 * 1024)}`),
      },
      { dict: HELVETICA },
    ]);
    expect(await timed(bytes)).toEqual({ refused: 'too_large', fast: true });
  });

  it('reads past nested trailer keywords and object stream entries that share or nest offsets', async () => {
    const nested = `${'trailer << /K '.repeat(60)}${'>> '.repeat(60)}`;
    expect(await timed(withJunk(hello(), nested.repeat(4_000)))).toEqual({
      text: 'Hello',
      fast: true,
    });
    const objectStream = (
      from: number,
      count: number,
      offset: (i: number) => number,
      body: string,
    ) => {
      const header = `${Array.from({ length: count }, (_, i) => `${from + i} ${offset(i)}`).join(' ')} `;
      return {
        dict: `<< /Type /ObjStm /N ${count} /First ${header.length} /Filter /FlateDecode >>`,
        stream: flate(`${header}${body}`),
      };
    };
    const bytes = pdf([
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      },
      { dict: '<< >>', stream: 'BT /F1 12 Tf 72 720 Td (Hello) Tj ET' },
      { dict: HELVETICA },
      objectStream(100, 20_000, () => 0, `[${'1 '.repeat(100_000)}]`),
      objectStream(30_000, 50_000, (i) => i, `${'('.repeat(50_000)}${')'.repeat(50_000)}`),
    ]);
    expect(await timed(bytes)).toEqual({ text: 'Hello', fast: true });
  });

  it('drops byte-order marks and trims a 60,000-space run before a line break', async () => {
    const cmap = 'begincmap 1 beginbfchar <01> <FEFF0042> endbfchar endcmap';
    const spaces = ' '.repeat(60_000);
    const bytes = pdf([
      { dict: '<< /Type /Catalog /Pages 2 0 R >>' },
      { dict: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      {
        dict: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      },
      {
        dict: '<< /Filter /FlateDecode >>',
        stream: flate(`BT /F1 12 Tf 0 0 Td (\\001a${spaces}b${spaces}) Tj 0 -20 Td (c) Tj ET`),
      },
      {
        dict: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>',
      },
      { dict: '<< >>', stream: cmap },
    ]);
    expect(await timed(bytes)).toEqual({ text: `Ba${spaces}b\nc`, fast: true });
  });
});
