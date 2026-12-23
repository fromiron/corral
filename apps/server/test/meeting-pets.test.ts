import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, expect, it } from 'vitest';
import {
  type ImageGenerationService,
  ImageGenerationUnavailable,
} from '../src/images-generation/service.ts';
import { installedPets, petSheets, registerMeetingPetRoutes } from '../src/meeting-pets.ts';

type Images = Pick<ImageGenerationService, 'draw'>;

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
});

function sheet(height = 1872, width = 1536) {
  const bytes = Buffer.alloc(40);
  bytes.write('RIFF', 0, 'latin1');
  bytes.write('WEBPVP8L', 8, 'latin1');
  bytes[20] = 0x2f;
  bytes.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21);
  return bytes;
}

const noImages: Images = {
  draw: async () => {
    throw new ImageGenerationUnavailable('no image profile', 'not_started');
  },
};

function serve(images: Images = noImages) {
  const root = mkdtempSync(join(tmpdir(), 'corral-pets-'));
  directories.push(root);
  const codex = join(root, 'codex', 'pets');
  const app = Fastify();
  app.addContentTypeParser('image/png', { parseAs: 'buffer', bodyLimit: 8 }, (_r, body, done) =>
    done(null, body),
  );
  const sheets = petSheets(join(root, 'sheets'));
  registerMeetingPetRoutes(app, sheets, installedPets(codex, sheets), images);
  const install = (id: string, manifest: object | string, bytes = sheet()) => {
    mkdirSync(join(codex, id), { recursive: true });
    writeFileSync(
      join(codex, id, 'pet.json'),
      typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
    );
    writeFileSync(join(codex, id, 'spritesheet.webp'), bytes);
  };
  const upload = (payload: Buffer) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/meeting-pets',
      headers: { 'content-type': 'image/webp' },
      payload,
    });
  return { app, root, install, upload };
}

it('keeps a pet sheet once and serves it by its face', async () => {
  const { app, upload } = serve();
  const first = await upload(sheet());
  expect(first.statusCode).toBe(201);
  const { face } = first.json();
  expect(face).toMatch(/^pet:[a-f0-9]{64}$/);
  expect((await upload(sheet())).json().face).toBe(face);
  expect((await upload(sheet(2288))).statusCode).toBe(201);
  const served = await app.inject(`/api/v1/meeting-pets/${face.slice(4)}`);
  expect(served.headers['content-type']).toBe('image/webp');
  expect(served.rawPayload.equals(sheet())).toBe(true);
});

it('refuses an image that is not a pet sheet and answers 404 for an unknown one', async () => {
  const { app, upload } = serve();
  expect((await upload(sheet(1000))).statusCode).toBe(400);
  expect((await upload(Buffer.from('<svg onload="x"/>'.padEnd(64)))).statusCode).toBe(400);
  expect((await app.inject(`/api/v1/meeting-pets/${'0'.repeat(64)}`)).statusCode).toBe(404);
});

it('lists the pets installed for Codex and leaves out broken or escaping ones', async () => {
  const { app, root, install } = serve();
  expect((await app.inject('/api/v1/codex-pets')).json()).toEqual({ pets: [] });
  install('tilly', { id: 'tilly', displayName: 'Tilly' });
  install('plain', {});
  install('broken', '{');
  writeFileSync(join(root, 'secret.webp'), sheet());
  install('escape', { displayName: 'Escape', spritesheetPath: '../../../secret.webp' });
  const { pets } = (await app.inject('/api/v1/codex-pets')).json();
  expect(pets.map((pet: { name: string }) => pet.name)).toEqual(['plain', 'Tilly']);
  const drawn = await app.inject(`/api/v1/meeting-pets/${pets[1].face.slice(4)}`);
  expect(drawn.statusCode).toBe(200);
});

it('draws with the attached pictures, and says when no image model is ready or the provider fails', async () => {
  const asked: unknown[] = [];
  let outcome: Error | null = null;
  const { app } = serve({
    draw: async (_id, args, references) => {
      asked.push([args, references.map(({ bytes }) => bytes.toString())]);
      if (outcome) throw outcome;
      return Buffer.from('drawn');
    },
  });
  const payload = {
    profileId: 'images',
    prompt: 'A calm octopus',
    size: '1024x1024',
    references: [Buffer.from('base').toString('base64')],
  };
  const draw = () => app.inject({ method: 'POST', url: '/api/v1/pet-drawings', payload });
  const drawn = await draw();
  expect(drawn.headers['content-type']).toBe('image/png');
  expect(drawn.payload).toBe('drawn');
  const { references: _references, ...args } = payload;
  expect(asked).toEqual([[args, ['base']]]);
  outcome = new ImageGenerationUnavailable('no image profile', 'not_started');
  expect((await draw()).statusCode).toBe(409);
  outcome = new ImageGenerationUnavailable('image provider HTTP 500', 'unknown');
  expect((await draw()).statusCode).toBe(502);
});
