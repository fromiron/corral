import type { WatchedPr } from './watch.ts';

export type RollupCheck = NonNullable<WatchedPr['statusCheckRollup']>[number];

const FAILED = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'ERROR',
]);
const RUNNING = new Set(['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS', 'WAITING', 'REQUESTED']);

const outcomeOf = (check: RollupCheck) => (check.conclusion || check.state || '').toUpperCase();

export const checkFailed = (check: RollupCheck) => FAILED.has(outcomeOf(check));

export function checkRunning(check: RollupCheck) {
  const status = (check.status ?? '').toUpperCase();
  return (status !== '' && status !== 'COMPLETED') || RUNNING.has(outcomeOf(check));
}

const momentOf = (value: string | undefined) => {
  const at = Date.parse(value ?? '');
  return at > 0 ? at : null;
};

const recencyOf = (check: RollupCheck) =>
  checkRunning(check)
    ? Number.POSITIVE_INFINITY
    : (momentOf(check.completedAt) ?? momentOf(check.startedAt) ?? Number.NEGATIVE_INFINITY);

const identityOf = (check: RollupCheck) =>
  JSON.stringify([check.workflowName ?? '', check.name ?? check.context ?? '']);

export function currentChecks(rollup: readonly RollupCheck[]): RollupCheck[] {
  return rollup.filter(
    (check) =>
      outcomeOf(check) !== 'CANCELLED' ||
      !rollup.some(
        (other) =>
          other !== check &&
          identityOf(other) === identityOf(check) &&
          recencyOf(other) > recencyOf(check),
      ),
  );
}
