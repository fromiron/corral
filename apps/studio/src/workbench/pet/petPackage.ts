import { PET_SHEET_FILE, PET_SHEET_MAX_BYTES, PetManifest } from '@corral/contracts';

export interface PetPackage {
  sheet: Blob;
  name?: string | undefined;
}

type Entry = { path: string; read(): Promise<Uint8Array<ArrayBuffer>> };

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const END_SIZE = 22;
const LONGEST_COMMENT = 0xffff;

async function inflate(bytes: Uint8Array<ArrayBuffer>) {
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > PET_SHEET_MAX_BYTES) {
      await reader.cancel();
      throw new Error('This file is too large for a pet.');
    }
    parts.push(value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

async function zipEntries(file: Blob): Promise<Entry[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer);
  let end = bytes.length - END_SIZE;
  const last = Math.max(0, end - LONGEST_COMMENT);
  while (end >= last && view.getUint32(end, true) !== END_OF_DIRECTORY) end -= 1;
  if (end < last) throw new Error('This is not a zip file.');
  const entries: Entry[] = [];
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
    if (view.getUint32(at, true) !== DIRECTORY_ENTRY) throw new Error('This zip file is damaged.');
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.push({
      path,
      read: async () => {
        const start =
          local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const packed = bytes.slice(start, start + size);
        return method === 0 ? packed : inflate(packed);
      },
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

const isZip = async (file: Blob) =>
  new TextDecoder().decode(await file.slice(0, 4).arrayBuffer()) === 'PK\x03\x04';

export async function readPetPackage(files: readonly File[]): Promise<PetPackage> {
  const [first] = files;
  if (!first || files.some((file) => file.size > PET_SHEET_MAX_BYTES))
    throw new Error('Choose one pet.');
  const entries =
    files.length === 1 && (await isZip(first))
      ? await zipEntries(first)
      : files.map((file) => ({
          path: file.name,
          read: async () => new Uint8Array(await file.arrayBuffer()),
        }));
  const described = entries.find(({ path }) => /(^|\/)pet\.json$/.test(path));
  const folder = described?.path.slice(0, -'pet.json'.length) ?? '';
  const manifest = described
    ? PetManifest.parse(JSON.parse(new TextDecoder().decode(await described.read())))
    : {};
  const wanted = folder + (manifest.spritesheetPath ?? PET_SHEET_FILE).replace(/^\.\//, '');
  const drawn =
    entries.find(({ path }) => path === wanted) ??
    (described ? undefined : entries.find(({ path }) => /\.(webp|png)$/i.test(path)));
  if (!drawn) throw new Error('This pet has no spritesheet.');
  return {
    sheet: new Blob([await drawn.read()], {
      type: /\.png$/i.test(drawn.path) ? 'image/png' : 'image/webp',
    }),
    name: manifest.displayName ?? manifest.id,
  };
}
