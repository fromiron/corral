import type { CSSProperties } from 'react';

export type PetPose = 'idle' | 'running' | 'jumping' | 'failed';

export function PetSprite({
  src,
  size,
  pose,
  loop,
}: {
  src: string;
  size: number;
  pose?: PetPose | undefined;
  loop?: { row: number; frames: number } | undefined;
}) {
  const style = {
    '--pet-size': `${size}px`,
    backgroundImage: `url("${src}")`,
    ...(loop ? { '--pet-row': loop.row, '--pet-frames': loop.frames } : {}),
  } as CSSProperties;
  return (
    <span
      aria-hidden
      data-pose={pose}
      data-loop={loop ? '' : undefined}
      className="pet-sprite block shrink-0"
      style={style}
    />
  );
}
