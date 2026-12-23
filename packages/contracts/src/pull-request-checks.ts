import { z } from 'zod';
import { GitHubNumber, GitHubRepository } from './attachments.ts';
import { Identifier } from './ids.ts';
import { PullRequestHead } from './pull-requests.ts';

const sha = PullRequestHead.shape.commit;
export const CI_LOG_LINES = 2000;
export const ActionsId = z.string().regex(/^[1-9][0-9]{0,19}$/);
const target = {
  expectedRepository: GitHubRepository,
  number: GitHubNumber,
  expectedHeadSha: sha,
};
export const PullRequestCheckLogQuery = z.strictObject({ ...target, jobId: ActionsId });
export type PullRequestCheckLogQuery = z.infer<typeof PullRequestCheckLogQuery>;
const unavailable = z.strictObject({
  jobId: ActionsId,
  unavailable: z.enum(['no_log', 'not_ready']),
});
export const PullRequestCheckLog = z.union([
  z.strictObject({
    jobId: ActionsId,
    step: z.string().nullable(),
    firstLine: z.int().positive(),
    lines: z
      .array(z.strictObject({ text: z.string(), error: z.boolean() }))
      .min(1)
      .max(CI_LOG_LINES),
    truncated: z.boolean(),
  }),
  unavailable,
]);
export type PullRequestCheckLog = z.infer<typeof PullRequestCheckLog>;
export const RerunPullRequestChecks = z.strictObject({
  operationId: Identifier,
  ...target,
  runIds: z
    .array(ActionsId)
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type RerunPullRequestChecks = z.infer<typeof RerunPullRequestChecks>;
export const PullRequestChecksRerun = z.strictObject({
  runs: z.array(
    z.strictObject({ runId: ActionsId, status: z.enum(['requested', 'refused', 'unknown']) }),
  ),
});
export type PullRequestChecksRerun = z.infer<typeof PullRequestChecksRerun>;

export const CiLogsRequest = z.strictObject({
  jobId: ActionsId.optional(),
  tail: z.int().min(1).max(CI_LOG_LINES).optional(),
});
export type CiLogsRequest = z.infer<typeof CiLogsRequest>;
const reference = { trust: z.literal('untrusted_reference'), number: GitHubNumber, headSha: sha };
export const CiLogsResult = z.union([
  z.strictObject({
    ...reference,
    failedChecks: z.array(
      z.strictObject({
        name: z.string(),
        workflow: z.string().nullable(),
        jobId: ActionsId.nullable(),
        url: z.url().nullable(),
      }),
    ),
  }),
  z.strictObject({
    ...reference,
    jobId: ActionsId,
    step: z.string().nullable(),
    truncated: z.boolean(),
    errorLines: z.array(z.int().positive()),
    text: z.string(),
  }),
  unavailable.extend(reference),
]);
export type CiLogsResult = z.infer<typeof CiLogsResult>;
