import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import {
  type InstalledPet,
  PET_CELL,
  PET_COLUMNS,
  PET_DRAWING_MAX_BYTES,
  PET_SHEET_FILE,
  PET_SHEET_MAX_BYTES,
  PET_SHEET_ROWS,
  PetDrawingRequest,
  type PetFace,
  PetManifest,
} from '@corral/contracts';
import type { FastifyInstance } from 'fastify';
import {
  type ImageGenerationService,
  ImageGenerationUnavailable,
} from './images-generation/service.ts';

const MANIFEST_MAX_BYTES = 64 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function webpSize(bytes: Buffer) {
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP')
    return null;
  const kind = bytes.toString('latin1', 12, 16);
  if (kind === 'VP8X')
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8L' && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (kind === 'VP8 ')
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  return null;
}

export function petSheetType(bytes: Buffer): 'image/png' | 'image/webp' | null {
  if (bytes.length < 32 || bytes.length > PET_SHEET_MAX_BYTES) return null;
  const png = bytes.subarray(0, 8).equals(PNG);
  const size = png
    ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : webpSize(bytes);
  const fits =
    size?.width === PET_CELL.width * PET_COLUMNS &&
    PET_SHEET_ROWS.some((rows) => size.height === PET_CELL.height * rows);
  return fits ? (png ? 'image/png' : 'image/webp') : null;
}

export function petSheets(directory: string) {
  return {
    async read(sheet: string) {
      const path = join(directory, sheet);
      return /^[a-f0-9]{64}$/.test(sheet) && existsSync(path) ? readFile(path) : null;
    },
    async save(bytes: Buffer): Promise<PetFace | null> {
      if (!petSheetType(bytes)) return null;
      const sheet = createHash('sha256').update(bytes).digest('hex');
      const path = join(directory, sheet);
      if (!existsSync(path)) {
        await mkdir(directory, { recursive: true });
        const temporary = `${path}.${randomUUID()}.tmp`;
        await writeFile(temporary, bytes, { mode: 0o600 });
        await rename(temporary, path);
      }
      return `pet:${sheet}`;
    },
  };
}

export function installedPets(directory: string, sheets: ReturnType<typeof petSheets>) {
  const take = async (petId: string): Promise<InstalledPet | null> => {
    const home = await realpath(join(directory, petId));
    const manifestPath = join(home, 'pet.json');
    if ((await stat(manifestPath)).size > MANIFEST_MAX_BYTES) return null;
    const manifest = PetManifest.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    const sheet = await realpath(join(home, manifest.spritesheetPath ?? PET_SHEET_FILE));
    if (!sheet.startsWith(home + sep) || (await stat(sheet)).size > PET_SHEET_MAX_BYTES)
      return null;
    const face = await sheets.save(await readFile(sheet));
    return face && { name: manifest.displayName ?? manifest.id ?? petId, face };
  };
  return async () => {
    const folders = (await readdir(directory).catch(() => [])).sort();
    const pets = await Promise.all(folders.map((petId) => take(petId).catch(() => null)));
    return pets.filter((pet) => pet !== null);
  };
}

export function registerMeetingPetRoutes(
  app: FastifyInstance,
  sheets: ReturnType<typeof petSheets>,
  installed: ReturnType<typeof installedPets>,
  images: Pick<ImageGenerationService, 'draw'>,
) {
  app.register(async (routes) => {
    routes.removeContentTypeParser('image/png');
    routes.addContentTypeParser(
      ['image/png', 'image/webp'],
      { parseAs: 'buffer', bodyLimit: PET_SHEET_MAX_BYTES },
      (_request, body, done) => done(null, body),
    );
    routes.post(
      '/api/v1/meeting-pets',
      { bodyLimit: PET_SHEET_MAX_BYTES },
      async ({ body }, reply) => {
        const face = Buffer.isBuffer(body) ? await sheets.save(body) : null;
        return face
          ? reply.code(201).send({ face })
          : reply.code(400).send({
              error: { code: 'SCHEMA_INVALID', message: 'This is not a Codex pet spritesheet.' },
            });
      },
    );
    routes.get<{ Params: { sheet: string } }>(
      '/api/v1/meeting-pets/:sheet',
      async ({ params }, reply) => {
        const bytes = await sheets.read(params.sheet);
        const type = bytes && petSheetType(bytes);
        return type
          ? reply
              .header('cache-control', 'private, max-age=31536000, immutable')
              .header('content-type', type)
              .header('x-content-type-options', 'nosniff')
              .send(bytes)
          : reply.code(404).send({ error: { code: 'TARGET_NOT_FOUND', message: 'No such pet.' } });
      },
    );
    routes.post(
      '/api/v1/pet-drawings',
      { bodyLimit: PET_DRAWING_MAX_BYTES },
      async (request, reply) => {
        const body = PetDrawingRequest.safeParse(request.body);
        if (!body.success)
          return reply
            .code(400)
            .send({ error: { code: 'SCHEMA_INVALID', message: 'Invalid pet drawing.' } });
        const { references, ...args } = body.data;
        const left = new AbortController();
        reply.raw.once('close', () => left.abort());
        try {
          const bytes = await images.draw(
            `pet_${randomUUID().replaceAll('-', '')}`,
            args,
            references.map((data, index) => ({
              name: `reference-${index + 1}.png`,
              mime: 'image/png',
              bytes: Buffer.from(data, 'base64'),
            })),
            left.signal,
          );
          return reply
            .header('cache-control', 'no-store')
            .header('x-content-type-options', 'nosniff')
            .type('image/png')
            .send(bytes);
        } catch (error) {
          if (!(error instanceof ImageGenerationUnavailable)) throw error;
          const ready = error.outcome === 'unknown';
          return reply.code(ready ? 502 : 409).send({
            error: {
              code: ready ? 'PROVIDER_FAILED' : 'IMAGE_PROFILE_UNAVAILABLE',
              message: error.message,
            },
          });
        }
      },
    );
    routes.get('/api/v1/codex-pets', async () => ({ pets: await installed() }));
  });
}
