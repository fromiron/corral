import { expect, it } from 'vitest';
import { compilePlanOptions } from '../src/plan-compiler.ts';

const input = {
  corralId: 'team',
  name: 'Team',
  brief: 'Write a report',
  criteria: Array.from({ length: 7 }, (_, i) => ({ itemId: `item${i}`, text: `Goal ${i}` })),
  options: { pattern: 'single' as const, finalApproval: true },
};
it('requires explicit selection or editing before converting decision criteria to a team plan', () => {
  expect(compilePlanOptions(input)).toMatchObject({
    ok: false,
    code: 'CRITERIA_LIMIT_EXCEEDED',
    total: 7,
    maxCount: 6,
    maxLength: 200,
  });
  expect(
    compilePlanOptions({ ...input, criteria: [{ itemId: 'item0', text: 'a'.repeat(201) }] }),
  ).toMatchObject({ ok: false, offendingIndices: [0] });
  const selected = { ...input, options: { ...input.options, selectedCriterionIds: ['item4'] } };
  const first = compilePlanOptions(selected);
  expect(first).toMatchObject({
    ok: true,
    draft: { definition: { input: { criteria: ['Goal 4'] } } },
  });
  expect(
    compilePlanOptions({ ...selected, options: { ...selected.options, reviewRounds: 2 } }),
  ).toMatchObject({
    ok: false,
    field: 'reviewRounds',
    reason: 'requires_review_pattern',
    suggestion: 'write_review',
  });
  expect(compilePlanOptions(selected)).toEqual(first);
  expect(
    compilePlanOptions({
      ...selected,
      options: { ...selected.options, permissionMode: 'accept_checks' } as typeof selected.options,
    }),
  ).toMatchObject({ ok: false });
});

it('builds runnable selected steps, review policy, model and breakpoints', async () => {
  const { compileDefinition } = await import('../src/compiler/index.ts');
  for (const options of [
    {
      pattern: 'research_write_review',
      includedSlots: ['researcher', 'writer'],
      slotModels: { writer: 'custom' },
    },
    { pattern: 'write_review', includedSlots: ['writer'] },
    {
      pattern: 'write_review',
      outrider: { enabled: true, modelProfile: 'model-b', mode: 'required_review' },
      reviewRounds: 3,
    },
  ] as const) {
    const result = compilePlanOptions({
      ...input,
      options: {
        ...options,
        ...(options.includedSlots ? { includedSlots: [...options.includedSlots] } : {}),
        selectedCriterionIds: ['item3'],
        finalApproval: true,
        breakpoints: ['writer'],
      } as import('@corral/contracts').PlanExecutionOptions,
    });
    expect(result).toMatchObject({ ok: true, breakpoints: ['write'] });
    if (!result.ok) throw Error(result.code);
    expect(compileDefinition(result.draft.definition).diagnostics).toEqual([]);
    if ('includedSlots' in options)
      expect(result.draft.definition.roles.map((r) => r.id)).toEqual(options.includedSlots);
    else
      expect(
        result.draft.definition.nodes.find((n) => n.type === 'output')?.requiredReviews,
      ).toHaveLength(1);
  }
});
