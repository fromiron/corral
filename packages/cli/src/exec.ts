import { setTimeout as delay } from 'node:timers/promises';
import { EvalSuiteDocument } from '@corral/contracts';
import {
  executeOnce as coreExecuteOnce,
  runSuite as coreRunSuite,
  type EvalSuite,
  resolveBuiltinPlaybook,
} from '@corral/core';

import { CliError, readJson } from './input.ts';

export {
  type EvalReport,
  type EvalSuite,
  type ExecResult,
  type QualityResult,
  summaryTable,
} from '@corral/core';

/** Reads and checks a suite file; every problem is reported before anything runs. */
export function loadSuite(
  path: string,
): { ok: true; suite: EvalSuite } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  let document: EvalSuiteDocument;
  try {
    const parsed = EvalSuiteDocument.safeParse(readJson(path, 'The suite', 4 * 1024 * 1024));
    if (!parsed.success)
      return { ok: false, errors: parsed.error.issues.map((issue) => issue.message) };
    document = parsed.data;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { ok: false, errors: [error.message] };
  }
  for (const variant of document.variants) {
    if (variant.playbook && !resolveBuiltinPlaybook(variant.playbook))
      errors.push(`variant ${variant.id}: playbook unavailable or changed`);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, suite: document };
}

type CliArguments<Args extends unknown[]> = Args extends [...infer Rest, infer Last]
  ? [...Rest, Omit<Last, 'waitForChange'>]
  : never;
const waitForChange = () => delay(100);

export function executeOnce(
  ...[transport, request, mode, options]: CliArguments<Parameters<typeof coreExecuteOnce>>
) {
  return coreExecuteOnce(transport, request, mode, {
    waitForChange,
    now: () => performance.now(),
    ...options,
  });
}
export function runSuite(
  ...[transport, suite, mode, options]: CliArguments<Parameters<typeof coreRunSuite>>
) {
  return coreRunSuite(transport, suite, mode, {
    waitForChange,
    now: () => performance.now(),
    ...options,
  });
}
