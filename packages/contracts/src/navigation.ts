import { z } from 'zod';
import { Identifier } from './ids.ts';

const runIds = z
  .array(Identifier)
  .refine((ids) => new Set(ids).size === ids.length, 'duplicate Run');

export const CompareReturnEnvelope = z
  .strictObject({
    originSessionId: Identifier.optional(),
    groupId: z.string().min(1).optional(),
    sourceRunIds: runIds.meta({ uniqueItems: true }).optional(),
    pickedRunIds: runIds.max(2).meta({ uniqueItems: true }),
    diffMode: z.boolean(),
    filterQuery: z.string(),
  })
  .refine(
    ({ groupId, sourceRunIds, pickedRunIds }) =>
      groupId !== undefined ||
      !sourceRunIds ||
      pickedRunIds.every((id) => sourceRunIds.includes(id)),
    'picked Run is outside the direct comparison',
  );
export type CompareReturnEnvelope = z.infer<typeof CompareReturnEnvelope>;
