import type { CSSProperties } from 'react';

export type PetPose = 'idle' | 'running' | 'jumping' | 'failed';

export function PetSprite({
  src,
  size,
  pose,
}: {
  src: string;
  size: number;
  pose?: PetPose | undefined;
}) {
  const style = { '--pet-size': `${size}px`, backgroundImage: `url("${src}")` } as CSSProperties;
  return <span aria-hidden data-pose={pose} className="pet-sprite block shrink-0" style={style} />;
}
