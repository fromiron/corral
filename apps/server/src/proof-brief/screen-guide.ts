import type { ScreenAction } from '@corral/contracts';

export type GuideView = {
  text: string;
  elements: { id: number; role: string; name: string }[];
  actions: ScreenAction[];
  pngBase64: string;
};

export type GuideDecision =
  | { kind: 'click' | 'hover'; id: number }
  | { kind: 'fill' | 'select'; id: number; value: string }
  | { kind: 'press'; id: number; key: Extract<ScreenAction, { kind: 'press' }>['key'] }
  | { kind: 'capture'; id?: number; focus: string; reason: string }
  | { kind: 'wait' }
  | { kind: 'stop' };

export type ScreenGuide = (view: GuideView) => Promise<GuideDecision>;
