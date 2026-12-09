import { z } from 'zod';
import { Identifier } from './ids.ts';

const base = { commandId: Identifier, expectedRevision: z.int().positive() };
export const ProjectLifecycleCommand = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('pin_project'), pinned: z.boolean() }),
  z.strictObject({ ...base, type: z.literal('remove_project') }),
]);
export type ProjectLifecycleCommand = z.infer<typeof ProjectLifecycleCommand>;
export const DefineProjectTask = z.strictObject({
  ...base,
  name: z.string().trim().min(1).max(200),
  command: z
    .string()
    .trim()
    .min(1)
    .max(32768)
    .refine((text) => !text.includes('\0')),
});
export type DefineProjectTask = z.infer<typeof DefineProjectTask>;
export interface DefinedProjectTask {
  taskId: string;
  name: string;
  command: string;
}
export interface ProjectLifecycleEvent {
  task?: DefinedProjectTask;
  commandId: string;
  projectId: string;
  type: 'project.meta-updated' | 'project.deleted';
  revision: number;
  pinnedAt: string | null;
  deletedAt: string | null;
}
