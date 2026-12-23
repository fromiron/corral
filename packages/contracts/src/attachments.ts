import { z } from 'zod';
import { canonicalJson } from './canonical-json.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import { PageOrigin, PagePath } from './page-annotation.ts';
import { PreviewObservationUrl } from './preview-observation.ts';
import { WorkspaceTarget } from './workbench.ts';

/** Monaco lines and UTF-16 columns are 1-based; the end is exclusive. */
export const TextRange = z
  .strictObject({
    startLine: z.int().min(1),
    startColumn: z.int().min(1),
    endLine: z.int().min(1),
    endColumn: z.int().min(1),
  })
  .refine(
    (range) =>
      range.endLine > range.startLine ||
      (range.endLine === range.startLine && range.endColumn > range.startColumn),
    'selection end must follow its start',
  );
export type TextRange = z.infer<typeof TextRange>;

const SourcePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !/^([/\\]|[A-Za-z]:)/.test(path) &&
      !path.includes('\\') &&
      !path.includes('\0') &&
      path
        .split('/')
        .every(
          (part) =>
            part !== '' &&
            part !== '.' &&
            part !== '..' &&
            !['.git', '.corral-state'].includes(part.toLowerCase()),
        ) &&
      !/^\.corral(?:\/|$)/i.test(path),
    'source path must be relative and normalized',
  );
const Tree = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const SnapshotSource = {
  hostId: WorkspaceTarget.shape.hostId,
  projectId: Identifier,
  sessionId: Identifier,
};
const TerminalRange = z
  .strictObject({
    startRow: z.int().min(0),
    startColumn: z.int().min(0),
    endRow: z.int().min(0),
    endColumn: z.int().min(0),
  })
  .refine(
    (range) =>
      range.endRow > range.startRow ||
      (range.endRow === range.startRow && range.endColumn > range.startColumn),
    'selection end must follow its start',
  );

export const GitHubRepository = z.string().regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/);
export const GitHubNumber = z.int().min(1).max(100_000_000);

export const ContextPinRequest = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('thread'), sessionId: Identifier }),
  z.strictObject({ kind: z.literal('github_number'), number: GitHubNumber }),
  z.strictObject({ kind: z.literal('issue'), number: GitHubNumber }),
  z.strictObject({ kind: z.literal('pull_request'), number: GitHubNumber }),
]);
export type ContextPinRequest = z.infer<typeof ContextPinRequest>;
export type GitHubPinDeniedReason =
  | 'not_github'
  | 'gh_missing'
  | 'gh_signed_out'
  | 'rate_limited'
  | 'timeout'
  | 'read_failed'
  | 'is_issue'
  | 'is_pull_request';
export const CONTEXT_PIN_MAX_BYTES = 24 * 1024;

export const REPLY_QUOTE_CONTEXT_MAX = 32;
export const REPLY_QUOTE_MAX_LENGTH = 8_000;

/** Captured, user-supplied source metadata; never authority or proof of the current source. */
export const TextAttachmentProvenance = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('preview'),
    target: WorkspaceTarget,
    leaseId: Identifier,
    operationId: Identifier.optional(),
    url: PreviewObservationUrl,
    capturedAt: z.iso.datetime(),
    pageRevision: z.int().min(0),
    sourceRevision: z.null(),
    screenshotHash: ContentHash.optional(),
  }),
  // A note on an ordinary page of the browser tab (features/browser-annotate.md 계약: 첨부).
  z.strictObject({
    kind: z.literal('page'),
    origin: PageOrigin,
    path: PagePath,
    pickedAt: z.iso.datetime(),
    generation: z.int().min(0),
    screenshotHash: ContentHash.optional(),
  }),
  z.strictObject({
    kind: z.literal('code'),
    target: WorkspaceTarget,
    path: SourcePath,
    snapshot: z.enum(['saved', 'draft']),
    baseHash: ContentHash.nullable(),
    bufferHash: ContentHash,
    editVersion: z.int().min(0),
    range: TextRange,
  }),
  z
    .strictObject({
      kind: z.literal('terminal'),
      target: WorkspaceTarget,
      terminalId: Identifier,
      generation: Identifier,
      outputSequence: z.int().min(0),
      buffer: z.enum(['normal', 'alternate']),
      cols: z.int().min(2).max(500),
      rows: z.int().min(1).max(500),
      range: TerminalRange,
    })
    .refine(
      (source) => source.range.startColumn <= source.cols && source.range.endColumn <= source.cols,
      'terminal selection columns exceed the captured width',
    ),
  z.strictObject({
    kind: z.literal('hunk'),
    ...SnapshotSource,
    from: Tree,
    to: Tree,
    path: SourcePath,
    patchHash: ContentHash,
    hunkIds: z
      .array(ContentHash)
      .min(1)
      .max(200)
      .refine((ids) => new Set(ids).size === ids.length, 'duplicate hunk'),
  }),
  z.strictObject({
    kind: z.literal('check'),
    ...SnapshotSource,
    verificationId: Identifier,
    commandId: Identifier,
    tree: Tree,
    fingerprint: ContentHash.optional(),
    configRevision: z.int().min(1).optional(),
    // Raw report stream digest; TextAttachment.sha256 hashes the captured display text instead.
    outputHash: ContentHash.optional(),
    outputTruncated: z.boolean().optional(),
    range: TextRange.optional(),
  }),
  z
    .strictObject({
      kind: z.literal('reply'),
      runId: Identifier,
      modelCallId: Identifier,
      // UTF-16 offsets into the reply's rendered body text; the end is exclusive.
      start: z.int().min(0),
      end: z.int().min(1),
      prefix: z.string().max(REPLY_QUOTE_CONTEXT_MAX),
      suffix: z.string().max(REPLY_QUOTE_CONTEXT_MAX),
    })
    .refine((source) => source.end > source.start, 'selection end must follow its start'),
  z.strictObject({
    kind: z.literal('meeting_answer'),
    sessionId: Identifier,
    roundId: Identifier,
    participantId: Identifier,
  }),
  z.strictObject({
    kind: z.literal('thread'),
    projectId: Identifier,
    sessionId: Identifier,
    revision: z.int().min(0),
    throughEntryId: Identifier.nullable(),
    throughRunId: Identifier.nullable(),
    turns: z.int().min(0),
    snapshotAt: z.iso.datetime(),
    truncated: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('issue'),
    repository: GitHubRepository,
    number: GitHubNumber,
    state: z.enum(['OPEN', 'CLOSED']),
    updatedAt: z.iso.datetime(),
    observedAt: z.iso.datetime(),
    truncated: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('pull_request'),
    repository: GitHubRepository,
    number: GitHubNumber,
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
    baseRefName: z.string().min(1).max(255),
    observedAt: z.iso.datetime(),
    truncated: z.boolean(),
  }),
]);
export type TextAttachmentProvenance = z.infer<typeof TextAttachmentProvenance>;

export const TEXT_ATTACHMENT_MAX_BYTES = 64 * 1024;
export const TEXT_ATTACHMENT_MAX_COUNT = 5;
export const TextAttachment = z
  .strictObject({
    kind: z.literal('text_attachment'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[^/\\\p{Cc}]+$/u),
    mime: z.enum([
      'text/plain',
      'text/markdown',
      'application/json',
      'text/csv',
      'application/pdf',
    ]),
    bytes: z.int().min(0).max(TEXT_ATTACHMENT_MAX_BYTES),
    sha256: ContentHash,
    provenance: TextAttachmentProvenance.optional(),
    text: z
      .string()
      .max(TEXT_ATTACHMENT_MAX_BYTES)
      .regex(/^[^\p{Cs}\0]*$/u),
  })
  .refine(
    (item) =>
      item.provenance?.kind !== 'reply' ||
      (item.text.length >= 1 && item.text.length <= REPLY_QUOTE_MAX_LENGTH),
    'a reply quote holds 1 to 8,000 characters',
  );
export type TextAttachment = z.infer<typeof TextAttachment>;

export function textAttachmentKey(item: TextAttachment): string {
  return canonicalJson([item.name, item.sha256, item.provenance ?? null]);
}
export const TextAttachments = z
  .array(TextAttachment)
  .max(TEXT_ATTACHMENT_MAX_COUNT)
  .refine(
    (items) => new Set(items.map(textAttachmentKey)).size === items.length,
    'duplicate text attachment',
  );

export const IMAGE_MAX_BYTES = 1024 * 1024;
export const IMAGE_MAX_COUNT = 3;
export const ImageAttachment = z.strictObject({
  kind: z.literal('image_attachment'),
  imageId: Identifier,
  name: TextAttachment.shape.name,
  mime: z.literal('image/png'),
  bytes: z.int().min(1).max(IMAGE_MAX_BYTES),
  sha256: ContentHash,
  width: z.int().min(1).max(2048),
  height: z.int().min(1).max(2048),
});
export type ImageAttachment = z.infer<typeof ImageAttachment>;
export const ImageAttachments = z
  .array(ImageAttachment)
  .max(IMAGE_MAX_COUNT)
  .refine(
    (items) => new Set(items.map((item) => item.imageId)).size === items.length,
    'duplicate image attachment',
  );
export const ImageInput = ImageAttachment.extend({
  data: z
    .string()
    .min(1)
    .max(Math.ceil(IMAGE_MAX_BYTES / 3) * 4),
});
export type ImageInput = z.infer<typeof ImageInput>;
