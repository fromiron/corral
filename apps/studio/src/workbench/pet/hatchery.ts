import type { PetsClient } from '@corral/client';
import { useSyncExternalStore } from 'react';
import { canvasEasel, type Easel, type PetSheetBoard } from './easel.ts';
import { type KeyName, MOTIONS, type PetMotion, type PetStyle } from './motions.ts';
import { motionPrompt, portraitPrompt } from './prompts.ts';

export interface PetOrder {
  look: string;
  style: PetStyle;
  profileId: string;
  reference?: File | undefined;
}

export type MotionState = 'waiting' | 'drawing' | 'done' | 'failed';

export interface Hatching {
  phase: 'asking' | 'sketching' | 'sketched' | 'moving';
  order: PetOrder | null;
  portrait: string | null;
  motions: Partial<Record<PetMotion, MotionState>>;
  sheet: string | null;
  problem: 'unreadable' | { said: string } | null;
}

const EMPTY: Hatching = {
  phase: 'asking',
  order: null,
  portrait: null,
  motions: {},
  sheet: null,
  problem: null,
};
const AT_ONCE = 3;

const reasonOf = (error: unknown) => ({
  said: error instanceof Error ? error.message : String(error),
});

export function createHatchery(pets: Pick<PetsClient, 'draw'>, easel: Easel = canvasEasel) {
  let now = EMPTY;
  let leaving = new AbortController();
  let key: KeyName = 'magenta';
  let canonical = '';
  let sheet: PetSheetBoard | null = null;
  let waiting: PetMotion[] = [];
  let drawn = new Set<PetMotion>();
  let busy = 0;
  const listeners = new Set<() => void>();
  const show = (change: Partial<Hatching>) => {
    now = { ...now, ...change };
    for (const listener of listeners) listener();
  };
  const mark = (motion: PetMotion, state: MotionState, change: Partial<Hatching> = {}) =>
    show({ ...change, motions: { ...now.motions, [motion]: state } });

  const drawMotion = async (order: PetOrder, motion: PetMotion) => {
    const { signal } = leaving;
    mark(motion, 'drawing');
    try {
      const strip = await pets.draw(
        {
          profileId: order.profileId,
          prompt: motionPrompt({ ...order, key }, motion),
          size: '1536x1024',
          references: [canonical, easel.guide(motion)],
        },
        signal,
      );
      const placed = await sheet?.place(motion, strip, key);
      if (signal.aborted) return;
      if (placed) drawn.add(motion);
      mark(
        motion,
        drawn.has(motion) ? 'done' : 'failed',
        placed ? { sheet: sheet?.shown() ?? null } : { problem: 'unreadable' },
      );
    } catch (error) {
      if (!signal.aborted)
        mark(motion, drawn.has(motion) ? 'done' : 'failed', { problem: reasonOf(error) });
    }
  };
  const next = () => {
    const { order } = now;
    while (order && busy < AT_ONCE) {
      const motion = waiting.shift();
      if (!motion) return;
      const mine = leaving;
      busy += 1;
      void drawMotion(order, motion).finally(() => {
        if (mine !== leaving) return;
        busy -= 1;
        next();
      });
    }
  };

  return {
    read: () => now,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    async sketch(order: PetOrder) {
      const { signal } = leaving;
      const before = now;
      show({ ...EMPTY, order, phase: 'sketching' });
      try {
        const given = order.reference ? await easel.reference(order.reference) : null;
        const color = given?.key ?? 'magenta';
        const image = await pets.draw(
          {
            profileId: order.profileId,
            prompt: portraitPrompt({ ...order, key: color }),
            size: '1024x1024',
            references: given ? [given.picture] : [],
          },
          signal,
        );
        const portrait = await easel.portrait(image, color);
        if (signal.aborted) return;
        key = color;
        canonical = portrait.reference;
        show({ phase: 'sketched', portrait: portrait.shown });
      } catch (error) {
        if (signal.aborted) return;
        show({
          phase: before.portrait ? 'sketched' : 'asking',
          order: before.portrait ? before.order : order,
          portrait: before.portrait,
          problem: reasonOf(error),
        });
      }
    },
    animate() {
      sheet = easel.sheet();
      waiting = [...MOTIONS];
      drawn = new Set();
      show({
        phase: 'moving',
        problem: null,
        motions: Object.fromEntries(MOTIONS.map((motion) => [motion, 'waiting'])),
      });
      next();
    },
    redraw(motion: PetMotion) {
      if (now.motions[motion] === 'drawing' || waiting.includes(motion)) return;
      waiting.push(motion);
      mark(motion, 'waiting', { problem: null });
      next();
    },
    async pack() {
      if (!sheet) throw new Error('There is no pet yet.');
      return sheet.blob();
    },
    discard() {
      leaving.abort();
      leaving = new AbortController();
      waiting = [];
      busy = 0;
      sheet = null;
      show(EMPTY);
    },
  };
}

type Hatchery = ReturnType<typeof createHatchery>;
const hatcheries = new WeakMap<PetsClient, Hatchery>();

export function useHatchery(pets: PetsClient) {
  const hatchery = hatcheries.get(pets) ?? createHatchery(pets);
  hatcheries.set(pets, hatchery);
  return { hatchery, hatching: useSyncExternalStore(hatchery.subscribe, hatchery.read) };
}
