import Ajv2020 from 'ajv/dist/2020.js';
import { expect, it } from 'vitest';
import {
  AcpToolOutcome,
  ChecksRollup,
  CompareReturnEnvelope,
  EvidenceAuthority,
  generateJsonSchemas,
  RunVerdictSummary,
} from '../src/index.ts';

it('keeps tool failure, permission refusal and unavailable observations distinct', () => {
  for (const outcome of [
    'tool_failed',
    'capability_denied',
    'timed_out',
    'process_exited_unconfirmed',
    'succeeded',
  ]) {
    expect(AcpToolOutcome.parse(outcome)).toBe(outcome);
  }
  expect(AcpToolOutcome.safeParse('failed').success).toBe(false);
  for (const source of ['host_verified', 'driver_reported', 'simulated', 'unobserved']) {
    expect(EvidenceAuthority.parse(source)).toBe(source);
  }
});

it('counts only evaluated candidates in the denominator', () => {
  const results = { kind: 'evaluated', passed: 1, evaluatedTotal: 2, unconfiguredSiblings: 1 };
  const progress = { kind: 'running', completed: 0, total: 2 };
  for (const rollup of [{ kind: 'unconfigured' }, { kind: 'not_run' }, progress, results]) {
    expect(ChecksRollup.parse(rollup)).toEqual(rollup);
  }
  for (const invalid of [
    { kind: 'unconfigured', passed: 0, evaluatedTotal: 3 },
    { ...results, passed: 0, evaluatedTotal: 0 },
    { ...results, passed: 3 },
    { ...results, unconfiguredSiblings: -1 },
    { ...progress, completed: 3 },
  ]) {
    expect(ChecksRollup.safeParse(invalid).success).toBe(false);
  }
});

it('can report a succeeded run with unresolved failures, missing usage and unknown file changes', () => {
  const verdict = {
    runStatus: 'succeeded',
    retriedBeforeSuccess: true,
    unresolvedToolFailures: 1,
    changedFilesCount: null,
    checks: { kind: 'not_run' },
    usageCompleteness: 'partial_unreported',
    evidenceAuthority: 'driver_reported',
    nextAction: 'inspect_failure',
  };
  expect(RunVerdictSummary.parse(verdict)).toEqual(verdict);
  expect(RunVerdictSummary.safeParse({ ...verdict, changedFilesCount: -1 }).success).toBe(false);
});

it('round-trips direct candidates and distinct ordered slots with the exact filter and no inferred origin', () => {
  const direct = {
    sourceRunIds: ['run_a', 'run_b', 'run_c'],
    pickedRunIds: ['run_c', 'run_a'],
    diffMode: true,
    filterQuery: '  #2 & 한글+%  ',
  };
  const group = {
    originSessionId: 'session_origin',
    groupId: `goal_round:${'s'.repeat(120)}:${'g'.repeat(120)}`,
    pickedRunIds: [],
    diffMode: false,
    filterQuery: '',
  };
  for (const entry of [direct, group]) {
    const queryValue = encodeURIComponent(JSON.stringify(entry));
    const value = JSON.parse(decodeURIComponent(queryValue));
    expect(CompareReturnEnvelope.parse(value)).toEqual(entry);
  }
  for (const pickedRunIds of [['run_b', 'run_b'], direct.sourceRunIds, ['unrelated']]) {
    expect(CompareReturnEnvelope.safeParse({ ...direct, pickedRunIds }).success).toBe(false);
  }
});

it('publishes the wire shapes for external JSON Schema readers', () => {
  const schemas = generateJsonSchemas();
  const ajv = new Ajv2020();
  const checks = ajv.compile(schemas['checks-rollup.schema.json']);
  expect(checks({ kind: 'unconfigured' })).toBe(true);
  expect(checks({ kind: 'running', completed: 0 })).toBe(false);
  expect(checks({ kind: 'not_run', passed: 0 })).toBe(false);
  const compare = ajv.compile(schemas['compare-return-envelope.schema.json']);
  expect(compare({ pickedRunIds: ['x', 'x'], diffMode: true, filterQuery: '' })).toBe(false);
});
