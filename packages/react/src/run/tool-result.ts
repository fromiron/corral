export interface ToolReading {
  text: string | null;
  images: string[];
}

const EDITED = new Set([
  'edit',
  'edit_hashline',
  'write',
  'write_file',
  'delete_file',
  'move_file',
]);
const PREVIEW_IMAGE = /^\/api\/v1\/sessions\/[^/]+\/preview-evidence\/[a-f0-9]{64}$/;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const list = (value: unknown) => (Array.isArray(value) ? value : null);
const said = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trimEnd().replace(/^(\s*\n)+/, '') : null;
const lines = (values: readonly (string | null)[]) => said(values.filter(Boolean).join('\n'));

function parts(content: readonly unknown[]): ToolReading {
  const items = content.map(record);
  const images = items.flatMap((item) =>
    typeof item?.url === 'string' && PREVIEW_IMAGE.test(item.url) ? [item.url] : [],
  );
  return {
    images,
    text: images.length
      ? null
      : lines(
          items.map((item) =>
            said(
              typeof item?.text === 'string' ? item.text.replace(/^### Result\nDone\s*$/, '') : '',
            ),
          ),
        ),
  };
}

function known(name: string, value: unknown): ToolReading | null {
  if (typeof value === 'string') return { text: said(value), images: [] };
  const body = record(value);
  if (!body) return null;
  const text = (words: string | null): ToolReading => ({ text: words, images: [] });
  if (body.applied === false) return text(lines([said(body.message), said(body.text)]));
  if ('output' in body) return text(said(record(body.output)?.text ?? body.output));
  const content = list(record(body.result)?.content) ?? list(body.content);
  if (content) return parts(content);
  if (typeof body.text === 'string') return text(said(body.text));
  if (EDITED.has(name)) return text(null);
  const files = list(body.files);
  if (name === 'list_files' && files)
    return text(lines(files.map((file) => said(record(file)?.path))));
  const results = list(body.results);
  if (name === 'search' && results)
    return text(
      lines(
        results.map((item) => {
          const found = record(item);
          const at = `${said(found?.host) ?? ''}${said(found?.path) ?? ''}`;
          return [said(found?.title), at].filter(Boolean).join(' · ');
        }),
      ),
    );
  return null;
}

export function toolReading(name: string, body: string): ToolReading & { raw: boolean } {
  let value: unknown = body;
  try {
    value = JSON.parse(body);
  } catch {}
  const reading = known(name, value);
  return reading
    ? { ...reading, raw: false }
    : { text: JSON.stringify(value, null, 2), images: [], raw: true };
}

export function withheldArguments(args: Record<string, unknown>): boolean {
  const keys = Object.keys(args);
  return (
    !keys.length ||
    (keys.length === 2 && typeof args.hash === 'string' && typeof args.bytes === 'number')
  );
}
