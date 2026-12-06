import { z } from 'zod';
import { CorralDefinition } from './definition.ts';
import { ContentHash, ResourcePath } from './harness.ts';
import { RegisteredCheck } from './project-tools.ts';
import { VisualScenarioConfig } from './proof-brief.ts';
export const SharedItem = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('crew'), path: ResourcePath, definition: CorralDefinition }),
  z.strictObject({
    kind: z.literal('skill'),
    path: ResourcePath,
    name: z.string(),
    description: z.string(),
    content: z.string(),
  }),
  z.strictObject({ kind: z.literal('check'), path: ResourcePath, definition: RegisteredCheck }),
  z.strictObject({
    kind: z.literal('scenario'),
    path: ResourcePath,
    definition: VisualScenarioConfig,
  }),
]);
export type SharedItem = z.infer<typeof SharedItem>;
export const TrustSharedConfig = z.strictObject({ expectedHash: ContentHash });
export interface SharedConfigStatus {
  state: 'absent' | 'untrusted' | 'trusted' | 'changed' | 'unreadable';
  reason?: string;
  diskHash: string | null;
  versionHash: string | null;
  trustedHash: string | null;
  items: SharedItem[];
  trustedItems: SharedItem[];
  commands: (RegisteredCheck & { trusted: false })[];
  notLoaded: { path: string }[];
  invalid: { kind: string; path: string; reason: string }[];
  diffAgainstTrusted: { added: string[]; modified: string[]; removed: string[] };
}
export interface SharedScenarioLaunch {
  service: z.infer<typeof import('./command-execution.ts').RegisteredPreviewService>;
  target: import('./project-tools.ts').ProjectToolTrustTarget;
  trusted: boolean;
}
