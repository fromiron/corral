import { deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { readPetPackage } from './petPackage.ts';

function zip(files: Record<string, string>) {
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const stored = path.endsWith('.webp');
    const data = stored ? Buffer.from(text) : deflateRawSync(text);
    const name = Buffer.from(path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(stored ? 0 : 8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    body.push(local, name, data);
    directory.push(entry, name);
    offset += 30 + name.length + data.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return new File([Buffer.concat([...body, listed, end])], 'pet.zip');
}

const manifest = JSON.stringify({ id: 'tilly', displayName: 'Tilly', kind: 'animal' });

it('reads a downloaded pet, with or without a folder around it', async () => {
  for (const folder of ['', 'tilly/']) {
    const pet = await readPetPackage([
      zip({
        '__MACOSX/spritesheet.webp': 'no',
        [`${folder}pet.json`]: manifest,
        [`${folder}spritesheet.webp`]: 'picture',
      }),
    ]);
    expect(pet.name).toBe('Tilly');
    expect(await pet.sheet.text()).toBe('picture');
  }
});

it('reads the two files of an unpacked pet, or its spritesheet alone', async () => {
  const sheet = new File(['picture'], 'cat.png');
  const described = new File(
    [JSON.stringify({ displayName: 'Cat', spritesheetPath: './cat.png' })],
    'pet.json',
  );
  expect(await readPetPackage([sheet, described])).toMatchObject({ name: 'Cat' });
  const alone = await readPetPackage([sheet]);
  expect(alone.sheet.type).toBe('image/png');
  expect(alone.name).toBeUndefined();
});

it('refuses a package without its spritesheet and a pet drawn on another grid', async () => {
  await expect(readPetPackage([zip({ 'pet.json': manifest })])).rejects.toThrow();
  const frame = { width: 64, height: 64, columns: 8 };
  const other = zip({ 'pet.json': JSON.stringify({ frame }), 'spritesheet.webp': 'picture' });
  await expect(readPetPackage([other])).rejects.toThrow();
});
