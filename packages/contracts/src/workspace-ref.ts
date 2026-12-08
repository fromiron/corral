import { z } from 'zod';
import { Identifier } from './ids.ts';

export const WorkspaceRef = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('session_paddock'), sessionId: Identifier }),
  z.strictObject({
    kind: z.literal('run_arm_paddock'),
    runId: Identifier,
    splitActivationId: Identifier,
    armIndex: z.int().nonnegative(),
  }),
]);
export type WorkspaceRef = z.infer<typeof WorkspaceRef>;
