import { toneColor } from '@corral/react/components';

const tones = ['blue', 'purple', 'green', 'amber', 'gray'] as const;

export function traceColors(order: readonly string[]) {
  return new Map(order.map((id, index) => [id, toneColor(tones[index % tones.length] ?? 'blue')]));
}
