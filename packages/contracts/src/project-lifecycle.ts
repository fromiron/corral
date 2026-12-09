import { z } from 'zod';
import { Identifier } from './ids.ts';

const base = { commandId: Identifier, expectedRevision: z.int().positive() };
export const ProjectLifecycleCommand = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('pin_project'), pinned: z.boolean() }),
  z.strictObject({ ...base, type: z.literal('remove_project') }),
]);
export type ProjectLifecycleCommand = z.infer<typeof ProjectLifecycleCommand>;
export interface ProjectLifecycleEvent {
  commandId: string;
  projectId: string;
  type: 'project.meta-updated' | 'project.deleted';
  revision: number;
  pinnedAt: string | null;
  deletedAt: string | null;
}
