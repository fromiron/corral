import { z } from 'zod';
import { Identifier } from './ids.ts';

export const WorkspaceRef = z.strictObject({
  kind: z.literal('session_paddock'),
  sessionId: Identifier,
});
export type WorkspaceRef = z.infer<typeof WorkspaceRef>;
