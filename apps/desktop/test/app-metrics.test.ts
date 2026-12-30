import { expect, it } from 'vitest';
import { cpuPercent, distribution } from '../scripts/app-metrics.ts';
import { checkBudgets, summarize } from '../scripts/app-performance.ts';

it('keeps raw measurements in order, reports actual counts and uses nearest ranks', () => {
  const values = Array.from({ length: 20 }, (_, index) => 20 - index);
  expect(distribution(values)).toEqual({ count: 20, samples: values, p50: 10, p95: 19, max: 20 });
  expect(distribution([11, 20, 13, 14, 15])).toMatchObject({ count: 5, p50: 14, p95: 20 });
  expect(() => distribution([])).toThrow();
  expect(() => distribution([1, NaN])).toThrow();
});

it('measures one-core CPU percent over the actual interval, excluding unknown process lifetimes', () => {
  const before = {
    at: 100,
    rssBytes: 1,
    cpuMs: new Map([
      [1, 100],
      [2, 500],
      [3, 900],
    ]),
  };
  const after = {
    at: 2600,
    rssBytes: 1,
    cpuMs: new Map([
      [1, 300],
      [2, 550],
      [4, 900],
    ]),
  };
  expect(cpuPercent(before, after)).toBe(10);
  expect(() => cpuPercent(before, before)).toThrow();
});

function report() {
  const bytes = distribution([200, 220]);
  const sample = {
    sidebarMs: 900,
    settingsMs: 1000,
    payload: { encodedBytes: 100, decodedBytes: 140, javascriptBytes: 90, resources: 5 },
  };
  return summarize(
    [sample],
    {
      inventory: {
        executableBytes: 300489674,
        runtimeBytes: 638752254,
        runtimeFiles: 10,
        unpackedBytes: 800000000,
        componentBytes: {
          node: 0,
          studio: 0,
          server: 0,
          dependencies: 0,
          nativeHelpers: 0,
          correspondingSource: 0,
          notices: 0,
          other: 0,
          appAsar: 0,
          electronAndOther: 0,
        },
      },
      firstSessionMs: 100,
      navigation: { intervalMs: 3000, switchReads: 500, reloadReads: 890 },
      sessionMs: distribution([80, 90]),
      briefMs: distribution([100, 120]),
      sessionSwitchMs: distribution([40, 60]),
      briefSwitchMs: distribution([70, 100]),
      idle: {
        intervalMs: distribution([2000, 2005]),
        cpuPercent: distribution([0, 1]),
        rssBytes: bytes,
        heapBytes: bytes,
      },
      conversation: {
        completedTurns: 2,
        requestedSeconds: 120,
        elapsedMs: [60000, 120000],
        rssBytes: bytes,
        heapBytes: bytes,
        initialRssBytes: 200,
        initialHeapBytes: 200,
        rssChangeBytes: 20,
        heapChangeBytes: 20,
      },
    },
    'a'.repeat(64),
    'appimage',
  );
}

it('detects delayed shells, rising idle CPU, payload and memory and rejects mismatched baselines', () => {
  const baseline = report();
  const current = report();
  expect(checkBudgets(current, baseline).failed).toEqual([]);
  Object.assign(current.metrics, {
    briefMs: 181,
    briefSwitchMs: 151,
    sessionSwitchMs: 91,
    idleCpuPercent: 3.1,
    payloadBytes: 126,
    conversationRssBytes: 276,
  });
  expect(checkBudgets(current, baseline).failed.sort()).toEqual([
    'briefMs',
    'briefSwitchMs',
    'conversationRssBytes',
    'idleCpuPercent',
    'payloadBytes',
    'sessionSwitchMs',
  ]);
  const rushed = { ...baseline, navigation: { ...baseline.navigation, intervalMs: 300 } };
  expect(() => checkBudgets(current, rushed)).toThrow(/workload/);
  const partial = { ...baseline, sessionSwitchMs: distribution([40]) };
  expect(() => checkBudgets(current, partial)).toThrow(/workload/);
  baseline.conversation.requestedSeconds++;
  expect(() => checkBudgets(current, baseline)).toThrow(/workload/);
});

it('keeps absolute startup and Linux size budgets even when a slower baseline would allow them', () => {
  const current = { ...report(), platform: 'linux' as const, arch: 'x64' as const };
  current.metrics.settingsMs = 240001;
  current.metrics.executableBytes = 331 * 1024 * 1024;
  current.metrics.runtimeBytes = 705 * 1024 * 1024;
  expect(checkBudgets(current, current).failed.sort()).toEqual([
    'executableBytes',
    'runtimeBytes',
    'settingsMs',
  ]);
});
