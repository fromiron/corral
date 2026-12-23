export const PET_MOTIONS = {
  idle: { row: 0, frames: 6 },
  'running-right': { row: 1, frames: 8 },
  waving: { row: 3, frames: 4 },
  jumping: { row: 4, frames: 5 },
  failed: { row: 5, frames: 8 },
  waiting: { row: 6, frames: 6 },
  running: { row: 7, frames: 6 },
  review: { row: 8, frames: 6 },
} as const;
export type PetMotion = keyof typeof PET_MOTIONS;
export const MOTIONS = Object.keys(PET_MOTIONS) as PetMotion[];
export const MIRRORED_ROW = 2;

export const PET_STYLES = [
  'auto',
  'pixel',
  'plush',
  'clay',
  'sticker',
  'flat-vector',
  '3d-toy',
  'painterly',
] as const;
export type PetStyle = (typeof PET_STYLES)[number];

export const KEY_COLORS = {
  magenta: [255, 0, 255],
  cyan: [0, 255, 255],
  yellow: [255, 255, 0],
  blue: [0, 0, 255],
  orange: [255, 127, 0],
  green: [0, 255, 0],
} as const;
export type KeyName = keyof typeof KEY_COLORS;
