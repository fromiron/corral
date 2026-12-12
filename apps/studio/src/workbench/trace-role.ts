import type { CorralDefinition } from '@corral/contracts';
import { toneColor } from '@corral/react/components';

const tones = ['blue', 'purple', 'green', 'amber', 'gray'] as const;

export function traceRoleTones(definition: CorralDefinition): (nodeId: string) => string {
  const ids = [
    ...new Set(definition.nodes.filter((node) => node.type === 'agent').map((n) => n.id)),
  ];
  const colors = new Map(ids.map((id, i) => [id, toneColor(tones[i % tones.length] ?? 'blue')]));
  return (id) => colors.get(id) ?? toneColor('gray');
}
