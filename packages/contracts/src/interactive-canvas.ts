import { z } from 'zod';

export const CANVAS_MAX_BYTES = 256 * 1024;
const color = z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i);
export const CanvasRegistration = z.strictObject({
  html: z
    .string()
    .min(1)
    .max(CANVAS_MAX_BYTES)
    .refine((value) => {
      if (value.length > CANVAS_MAX_BYTES) return false;
      if (value.length * 3 <= CANVAS_MAX_BYTES || !/[\u0080-\uffff]/.test(value)) return true;
      let bytes = 0;
      for (let i = 0; i < value.length; i++) {
        const code = value.codePointAt(i) ?? 0;
        bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
        if (bytes > CANVAS_MAX_BYTES) return false;
        if (code >= 65536) i++;
      }
      return true;
    }, 'Canvas exceeds byte limit'),
  theme: z
    .strictObject({
      '--background': color.optional(),
      '--foreground': color.optional(),
      '--accent': color.optional(),
    })
    .optional(),
});
export const InteractiveCanvas = z.strictObject({
  kind: z.literal('interactive_canvas'),
  id: z.uuid(),
  bytes: z.int().positive().max(CANVAS_MAX_BYTES),
  provenance: z.literal('generated_preview'),
  inertFallback: z.literal(true),
});
export type InteractiveCanvas = z.infer<typeof InteractiveCanvas>;
