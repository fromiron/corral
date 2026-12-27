import { z } from 'zod';
import { canonicalJson } from './canonical-json.ts';
import { PiEditInput } from './coding.ts';
import { HarnessBindingRef } from './harness.ts';
import { Identifier, SchemaVersion } from './ids.ts';
import { ModelChoice } from './model-choice.ts';

export const EvalExpectation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('exact'), text: z.string().max(65536) }),
  z.strictObject({
    kind: z.literal('includes'),
    all: z.array(z.string().min(1).max(4000)).min(1).max(40),
  }),
  z.strictObject({
    kind: z.literal('json'),
    value: z
      .json()
      .refine((value) => JSON.stringify(value).length <= 65536, 'expected JSON too large'),
  }),
]);
export type EvalExpectation = z.infer<typeof EvalExpectation>;
export const EvalGroup = z.enum([
  'baseline',
  'mandatory_skill',
  'deterministic_check',
  'review_repair',
  'coding_tool',
]);
export type EvalGroup = z.infer<typeof EvalGroup>;
export const SkillEvalGroup = z.enum([
  'baseline',
  'prompt_only',
  'core_skills',
  'design_skills',
  'specialist_skills',
]);
export const ToolEvalGroup = z.enum(['baseline', 'read_batch', 'code_graph', 'both']);
export type ToolEvalGroup = z.infer<typeof ToolEvalGroup>;
export const EvalSuiteGroup = z.union([EvalGroup, SkillEvalGroup, ToolEvalGroup]);
export type EvalSuiteGroup = z.infer<typeof EvalSuiteGroup>;
export const EvalWorkspace = z.strictObject({
  projectId: Identifier,
  baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});
const label = z.string().min(1).max(80);
export const EvalSuiteDocument = z
  .strictObject({
    schemaVersion: SchemaVersion,
    comparison: z.enum(['personal_harness', 'skill_quality', 'tool_access']).optional(),
    repetitions: z.int().min(1).max(10).optional(),
    workspace: EvalWorkspace.optional(),
    briefs: z
      .array(
        z.strictObject({
          id: label,
          brief: z.string().min(1).max(20000),
          phase: z.enum(['calibration', 'holdout']).optional(),
          expected: EvalExpectation.optional(),
          skillExpectation: z
            .strictObject({
              required: z.array(Identifier).max(64),
              forbidden: z.array(Identifier).max(64),
            })
            .refine(
              (value) =>
                new Set(value.required).size === value.required.length &&
                new Set(value.forbidden).size === value.forbidden.length &&
                !value.required.some((name) => value.forbidden.includes(name)),
              'skill expectations must be distinct',
            )
            .optional(),
        }),
      )
      .min(1)
      .max(100),
    variants: z
      .array(
        z.strictObject({
          id: label,
          choice: ModelChoice,
          harness: HarnessBindingRef.optional(),
          group: EvalSuiteGroup.optional(),
        }),
      )
      .min(1)
      .max(20),
  })
  .superRefine((suite, ctx) => {
    const groups = suite.variants.map((variant) => variant.group);
    if (suite.comparison === 'tool_access') {
      if (
        groups.length !== ToolEvalGroup.options.length ||
        ToolEvalGroup.options.some((group) => !groups.includes(group))
      )
        ctx.addIssue({
          code: 'custom',
          message:
            'tool_access requires one variant for each of baseline, read_batch, code_graph and both',
        });
      if (!suite.workspace)
        ctx.addIssue({ code: 'custom', message: 'tool_access requires a pinned workspace' });
      const bindings = suite.variants.map(({ choice, harness }) =>
        canonicalJson([choice, harness ?? null]),
      );
      if (suite.variants.some(({ choice }) => choice.externalAgent) || new Set(bindings).size !== 1)
        ctx.addIssue({
          code: 'custom',
          message: 'tool_access requires identical managed model choices and harness bindings',
        });
    } else if (suite.comparison === 'skill_quality') {
      if (
        groups.length < 2 ||
        !groups.includes('baseline') ||
        new Set(groups).size !== groups.length ||
        groups.some((group) => !SkillEvalGroup.safeParse(group).success)
      )
        ctx.addIssue({
          code: 'custom',
          message: 'skill_quality requires baseline and distinct skill comparison groups',
        });
    } else {
      if (suite.repetitions !== undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'repetitions requires skill_quality or tool_access',
        });
      if (groups.some((group) => group !== undefined && !EvalGroup.safeParse(group).success))
        ctx.addIssue({ code: 'custom', message: 'skill and tool groups require their comparison' });
    }
    if (
      (suite.comparison === 'skill_quality' || suite.comparison === 'tool_access') &&
      suite.briefs.length * suite.variants.length * (suite.repetitions ?? 1) > 500
    )
      ctx.addIssue({ code: 'custom', message: `${suite.comparison} exceeds 500 case executions` });
    for (const [name, rows] of [
      ['brief', suite.briefs],
      ['variant', suite.variants],
    ] as const) {
      const seen = new Set<string>();
      for (const row of rows) {
        if (seen.has(row.id))
          ctx.addIssue({ code: 'custom', message: `duplicate ${name} id ${row.id}` });
        seen.add(row.id);
      }
    }
    if (
      suite.comparison === 'personal_harness' &&
      (suite.variants.length !== 5 ||
        EvalGroup.options.some(
          (group) => suite.variants.filter((variant) => variant.group === group).length !== 1,
        ))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'personal_harness requires one variant for each of the five comparison groups',
      });
  });
export type EvalSuiteDocument = z.infer<typeof EvalSuiteDocument>;

export const CodingEvalSuite = z
  .strictObject({
    schemaVersion: SchemaVersion,
    kind: z.literal('coding_tools'),
    fixtures: z
      .array(
        z.strictObject({
          id: Identifier,
          before: z.string().max(512 * 1024),
          expected: z.string().max(512 * 1024),
          changedBeforeApply: z
            .string()
            .max(512 * 1024)
            .optional(),
          edits: PiEditInput.shape.edits,
          hashlinePatch: z
            .string()
            .min(1)
            .max(512 * 1024),
        }),
      )
      .min(1)
      .max(50),
  })
  .refine(
    (suite) => new Set(suite.fixtures.map((row) => row.id)).size === suite.fixtures.length,
    'duplicate fixture ID',
  );
export type CodingEvalSuite = z.infer<typeof CodingEvalSuite>;
