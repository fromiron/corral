import type { PetDrawingRequest } from '@corral/contracts';
import { expect, it, vi } from 'vitest';
import type { Easel } from './easel.ts';
import { createHatchery } from './hatchery.ts';
import { MOTIONS } from './motions.ts';

function setUp(unreadable = new Set<string>()) {
  const placed: string[] = [];
  const easel: Easel = {
    reference: async () => ({ picture: 'reference', key: 'green' }),
    portrait: async () => ({ shown: 'data:portrait', reference: 'canonical' }),
    guide: (motion) => `guide ${motion}`,
    sheet: () => ({
      place: async (motion) => {
        if (unreadable.delete(motion)) return false;
        placed.push(motion);
        return true;
      },
      shown: () => `data:${placed.length}`,
      blob: async () => new Blob([placed.join()]),
    }),
  };
  const open: { request: PetDrawingRequest; signal: AbortSignal; answer: () => void }[] = [];
  const draw = vi.fn(
    (request: PetDrawingRequest, signal: AbortSignal) =>
      new Promise<Blob>((resolve) => {
        open.push({ request, signal, answer: () => resolve(new Blob()) });
      }),
  );
  const hatchery = createHatchery({ draw }, easel);
  const settle = () => new Promise((done) => setTimeout(done, 0));
  const answerAll = async () => {
    while (open.length) {
      open.shift()?.answer();
      await settle();
    }
  };
  return { hatchery, draw, open, placed, settle, answerAll };
}

const order = { look: 'a calm octopus', style: 'auto', profileId: 'images' } as const;

it('draws the motions only after the portrait is accepted, a few at a time and on its picture', async () => {
  const { hatchery, draw, open, placed, settle, answerAll } = setUp();
  void hatchery.sketch(order);
  await settle();
  await answerAll();
  expect(hatchery.read()).toMatchObject({ phase: 'sketched', portrait: 'data:portrait' });
  expect(draw).toHaveBeenCalledTimes(1);
  hatchery.animate();
  expect(open).toHaveLength(3);
  expect(open[0]?.request.references).toEqual(['canonical', 'guide idle']);
  await answerAll();
  expect([...placed].sort()).toEqual([...MOTIONS].sort());
  expect(Object.values(hatchery.read().motions).every((state) => state === 'done')).toBe(true);
});

it('draws again only the motion that could not be read', async () => {
  const { hatchery, draw, settle, answerAll } = setUp(new Set(['jumping']));
  void hatchery.sketch(order);
  await settle();
  await answerAll();
  hatchery.animate();
  await answerAll();
  expect(hatchery.read().motions).toMatchObject({ jumping: 'failed', idle: 'done' });
  draw.mockClear();
  hatchery.redraw('jumping');
  await answerAll();
  expect(draw).toHaveBeenCalledTimes(1);
  expect(hatchery.read().motions.jumping).toBe('done');
});

it('keeps the drawn motion when drawing it again cannot be read', async () => {
  const unreadable = new Set<string>();
  const { hatchery, settle, answerAll } = setUp(unreadable);
  void hatchery.sketch(order);
  await settle();
  await answerAll();
  hatchery.animate();
  await answerAll();
  unreadable.add('jumping');
  hatchery.redraw('jumping');
  await answerAll();
  expect(hatchery.read()).toMatchObject({ motions: { jumping: 'done' }, problem: 'unreadable' });
});

it('stops the drawings under way when the pet is thrown away', async () => {
  const { hatchery, draw, open, settle, answerAll } = setUp();
  void hatchery.sketch(order);
  await settle();
  await answerAll();
  hatchery.animate();
  const underWay = [...open];
  hatchery.discard();
  expect(underWay.every(({ signal }) => signal.aborted)).toBe(true);
  await answerAll();
  expect(draw).toHaveBeenCalledTimes(4);
  expect(hatchery.read()).toMatchObject({ phase: 'asking', motions: {}, sheet: null });
});
