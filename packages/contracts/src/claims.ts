import { z } from 'zod';

export const ClaimKind = z.enum(['tests', 'build', 'files', 'behavior', 'other']);
export type ClaimKind = z.infer<typeof ClaimKind>;

export const ClaimLines = z
  .strictObject({ from: z.int().min(1), to: z.int().min(1) })
  .refine((lines) => lines.to >= lines.from, 'to must not come before from');
export type ClaimLines = z.infer<typeof ClaimLines>;

export const ReportClaimsArgs = z.strictObject({
  claims: z
    .array(
      z.strictObject({
        kind: ClaimKind,
        text: z.string().min(1).max(160),
        cites: z
          .array(z.strictObject({ ref: z.string().min(1).max(300), lines: ClaimLines.optional() }))
          .max(3),
      }),
    )
    .max(8),
});
export type ReportClaimsArgs = z.infer<typeof ReportClaimsArgs>;

export type ClaimReport = 'present' | 'missing' | 'unavailable' | 'not_offered';

export type ClaimStatus = 'backed' | 'contradicted' | 'unbacked' | 'not_checkable';

export type ClaimCiteOutcome =
  | 'pass_end'
  | 'fail_end'
  | 'earlier_snapshot'
  | 'no_verdict'
  | 'pending'
  | 'no_end'
  | 'not_found'
  | 'wrong_kind';

export interface RunClaimCite {
  ref: string;
  evidenceId: string | null;
  evidenceName?: string;
  outcome: ClaimCiteOutcome;
  lines: ClaimLines | null;
  linesValid: boolean | null;
}

export interface RunClaim {
  claimId: string;
  executionId: string;
  toolCallId: string;
  kind: ClaimKind;
  text: string;
  status: ClaimStatus;
  cites: RunClaimCite[];
}

export interface RunClaims {
  claimReport: ClaimReport;
  claims: RunClaim[];
}
