import { z } from 'zod';
import { GenerateImageArgs } from './media-artifact.ts';
import type { PetFace } from './meeting.ts';

export const PET_CELL = { width: 192, height: 208 } as const;
export const PET_COLUMNS = 8;
export const PET_SHEET_ROWS = [9, 11] as const;
export const PET_SHEET_MAX_BYTES = 16 * 1024 * 1024;
export const PET_SHEET_FILE = 'spritesheet.webp';

const text = z.string().trim().min(1).optional().catch(undefined);
export const PetManifest = z.object({
  id: text,
  displayName: text,
  description: text,
  spritesheetPath: text,
  frame: z
    .object({
      width: z.literal(PET_CELL.width),
      height: z.literal(PET_CELL.height),
      columns: z.literal(PET_COLUMNS).optional(),
    })
    .optional(),
});
export type PetManifest = z.infer<typeof PetManifest>;

export interface InstalledPet {
  name: string;
  face: PetFace;
}

export const petSheetPath = (face: PetFace) => `/api/v1/meeting-pets/${face.slice(4)}`;

export const PET_DRAWING_MAX_BYTES = 24 * 1024 * 1024;
export const PetDrawingRequest = GenerateImageArgs.pick({
  profileId: true,
  prompt: true,
  size: true,
}).extend({ references: z.array(z.base64()).max(3) });
export type PetDrawingRequest = z.infer<typeof PetDrawingRequest>;
