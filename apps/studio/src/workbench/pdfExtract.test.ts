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
