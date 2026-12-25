import type { CSSProperties } from 'react';

export type PetPose = 'idle' | 'waving' | 'jumping' | 'failed' | 'waiting' | 'running' | 'review';

export function PetSprite({
  src,
  size,
  pose,
  loop,
  onAnimationEnd,
}: {
  src: string;
  size: number | string;
  pose?: PetPose | undefined;
  loop?: { row: number; frames: number } | undefined;
  onAnimationEnd?: (() => void) | undefined;
}) {
  const style = {
    '--pet-size': typeof size === 'number' ? `${size}px` : size,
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
      onAnimationEnd={onAnimationEnd}
    />
  );
}
