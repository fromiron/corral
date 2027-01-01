import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, type Page, type Request } from '@playwright/test';
import { lastRunSucceeded, requestBox, runGoing } from '../../studio/e2e/workbench.ts';
import { cpuPercent, distribution, packageInventory, sampleProcessTree } from './app-metrics.ts';

export const startupLimit = 240_000;
const navigationIntervalMs = 3000;

export async function initialPayload(page: Page) {
  const payload = await page.evaluate(() => {
    const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    const navigation = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    let encodedBytes = 0;
    let decodedBytes = 0;
    let javascriptBytes = 0;
    for (const entry of [...navigation, ...resources]) {
      encodedBytes += entry.encodedBodySize;
      decodedBytes += entry.decodedBodySize;
      if (new URL(entry.name).pathname.endsWith('.js')) javascriptBytes += entry.decodedBodySize;
    }
    return { encodedBytes, decodedBytes, javascriptBytes, resources: resources.length };
  });
  assert(payload.resources < 250, 'Initial resource timing buffer may be truncated');
  assert(payload.encodedBytes > 0 && payload.javascriptBytes > 0, 'Initial payload unavailable');
  return payload;
}

export type LaunchSample = {
  sidebarMs: number;
  settingsMs: number;
  payload: Awaited<ReturnType<typeof initialPayload>>;
};

async function makeSession(page: Page, scratch: string, profile: string) {
  const repo = join(scratch, 'project');
  await mkdir(repo);
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgSign=false',
        '-c',
        `core.hooksPath=${join(scratch, 'no-hooks')}`,
        ...args,
      ],
      { cwd: repo, windowsHide: true, stdio: 'ignore' },
    );
  git('init', '-q');
  await writeFile(join(repo, 'README.md'), 'Review fixture\n');
  git('add', 'README.md');
  git('commit', '-qm', 'Fixture');
  const { sessionId, bindingId } = await page.evaluate(async (path) => {
    const health = await (await fetch('/api/v1/health')).json();
    if (health.ok !== true || health.live !== false) throw new Error('Expected a simulated server');
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const send = async (route: string, body: unknown, method = 'POST') => {
      const response = await fetch(`/api/v1${route}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`Desktop fixture failed (HTTP ${response.status})`);
      return response.json();
    };
    const { binding } = await send('/projects/default/workspace', { path }, 'PUT');
    const { session } = await send('/sessions', { projectId: 'default', title: 'Desktop timing' });
    await send(`/sessions/${encodeURIComponent(session.sessionId)}/worktree`, {});
    return { sessionId: String(session.sessionId), bindingId: String(binding.bindingId) };
  }, repo);
  assert(/^[a-zA-Z0-9_-]+$/.test(sessionId) && /^[a-zA-Z0-9_-]+$/.test(bindingId));
  await writeFile(
    join(profile, 'playbook-profile', 'worktrees', bindingId, sessionId, 'README.md'),
    'Updated review fixture\n',
  );
  return sessionId;
}

type Shell = 'chat-timeline' | 'proof-brief' | 'chat-composer';

async function measureRoute(page: Page, route: string, target: Shell) {
  await page.goto(new URL(route, page.url()).href, { waitUntil: 'commit', timeout: 30_000 });
  return visibleShellMs(page, target);
}

async function measureSwitch(page: Page, name: string, target: Shell, path: string) {
  const link = page.getByRole('link', { name, exact: true });
  const mark = 'corral-route-click';
  await link.evaluate((node, key) => {
    performance.clearMarks(key);
    node.addEventListener('click', () => performance.mark(key), { capture: true, once: true });
  }, mark);
  const firstFrame = visibleShellMs(page, target, { path, mark });
  const [ms] = await Promise.all([firstFrame, link.click()]);
  await expect(page.getByTestId(target)).toBeVisible();
  return ms;
}

async function visibleShellMs(
  page: Page,
  target: Shell,
  transition?: { path: string; mark: string },
) {
  const handle = await page.waitForFunction(
    ({ testId, transition }) => {
      if (transition && location.pathname !== transition.path) return null;
      const shell = document.querySelector(`[data-testid="${testId}"]`);
      const rect = shell?.getBoundingClientRect();
      if (
        !shell ||
        !rect?.width ||
        !rect.height ||
        rect.top >= innerHeight ||
        rect.bottom <= 0 ||
        rect.left >= innerWidth ||
        rect.right <= 0 ||
        !shell.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      )
        return null;
      const start = transition
        ? performance.getEntriesByName(transition.mark, 'mark')[0]?.startTime
        : 0;
      if (start === undefined)
        throw new Error('The in-app switch reloaded the page or missed the click');
      return performance.now() - start;
    },
    { testId: target, transition },
    { polling: 'raf', timeout: 30_000 },
  );
  const ms = await handle.jsonValue();
  await handle.dispose();
  assert(typeof ms === 'number' && ms > 0);
  return ms;
}

async function measureNavigation(page: Page, session: string, route: string) {
  const reader = `/review/${session}`;
  let reads = 0;
  const count = (request: Request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.startsWith('/api/v1/'))
      reads++;
  };
  const intervalMs = navigationIntervalMs;
  const series = async (open: () => Promise<number>, back: () => Promise<number>) => {
    const start = reads;
    const brief: number[] = [];
    const timeline: number[] = [];
    for (let index = 0; index < 20; index++) {
      for (const [measure, samples] of [
        [open, brief],
        [back, timeline],
      ] as const) {
        const due = performance.now() + intervalMs;
        samples.push(await measure());
        await delay(Math.max(0, due - performance.now()));
      }
    }
    return { brief: distribution(brief), timeline: distribution(timeline), reads: reads - start };
  };
  page.on('request', count);
  try {
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    const switches = await series(
      () => measureSwitch(page, 'Open reading view', 'proof-brief', reader),
      () => measureSwitch(page, 'Back to Changes', 'chat-timeline', route),
    );
    assert.equal(
      await page.evaluate(() => performance.timeOrigin),
      documentStart,
      'Unexpected reload',
    );
    const reloads = await series(
      () => measureRoute(page, reader, 'proof-brief'),
      () => measureRoute(page, route, 'chat-timeline'),
    );
    return {
      navigation: { intervalMs, switchReads: switches.reads, reloadReads: reloads.reads },
      sessionMs: reloads.timeline,
      briefMs: reloads.brief,
      briefSwitchMs: switches.brief,
      sessionSwitchMs: switches.timeline,
    };
  } finally {
    page.off('request', count);
  }
}

export async function measureUsage(
  page: Page,
  pid: number,
  scratch: string,
  profile: string,
  executable: string,
  candidate: string,
  sessionSeconds: number,
) {
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => (await cdp.send('Runtime.getHeapUsage')).usedSize;
  const idle = [];
  let previous = sampleProcessTree(pid);
  assert(previous.cpuMs.size >= 3, 'Expected the app, renderer and bundled server');
  for (let index = 0; index < 5; index++) {
    await delay(2000);
    const sample = sampleProcessTree(pid);
    idle.push({
      intervalMs: sample.at - previous.at,
      cpuPercent: cpuPercent(previous, sample),
      rssBytes: sample.rssBytes,
      heapBytes: await heap(),
    });
    previous = sample;
  }
  const session = await makeSession(page, scratch, profile);
  const route = `/sessions/${session}`;
  const firstSessionMs = await measureRoute(page, route, 'chat-composer');
  await expect(requestBox(page)).toBeEditable({ timeout: 30000 });
  const before = sampleProcessTree(pid);
  const beforeHeap = await heap();
  const turns = 20;
  const conversation = [];
  const documentStart = await page.evaluate(() => performance.timeOrigin);
  for (let turn = 1; turn <= turns; turn++) {
    await requestBox(page).fill(`Check fixture item ${turn}.`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(runGoing(page)).toBeAttached({ timeout: 30000 });
    await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 30000 });
    const due = before.at + (sessionSeconds * 1000 * turn) / turns;
    await delay(Math.max(0, due - performance.now()));
    const sample = sampleProcessTree(pid);
    conversation.push({
      elapsedMs: sample.at - before.at,
      rssBytes: sample.rssBytes,
      heapBytes: await heap(),
    });
  }
  assert.equal(
    await page.evaluate(() => performance.timeOrigin),
    documentStart,
    'Session reloaded',
  );
  await cdp.detach();
  await page.locator('[data-session-brief]').click();
  assert.equal(
    await page.evaluate(() => performance.timeOrigin),
    documentStart,
    'Unexpected reload',
  );
  const navigation = await measureNavigation(page, session, route);
  await expect(lastRunSucceeded(page)).toBeVisible({ timeout: 30000 });
  const last = conversation.at(-1);
  assert(last);
  const inventory = packageInventory(executable, sampleProcessTree(pid), candidate);
  return {
    inventory,
    firstSessionMs,
    ...navigation,
    idle: {
      intervalMs: distribution(idle.map((entry) => entry.intervalMs)),
      cpuPercent: distribution(idle.map((entry) => entry.cpuPercent)),
      rssBytes: distribution(idle.map((entry) => entry.rssBytes)),
      heapBytes: distribution(idle.map((entry) => entry.heapBytes)),
    },
    conversation: {
      completedTurns: turns,
      requestedSeconds: sessionSeconds,
      elapsedMs: conversation.map((entry) => entry.elapsedMs),
      rssBytes: distribution(conversation.map((entry) => entry.rssBytes)),
      heapBytes: distribution(conversation.map((entry) => entry.heapBytes)),
      initialRssBytes: before.rssBytes,
      initialHeapBytes: beforeHeap,
      rssChangeBytes: last.rssBytes - before.rssBytes,
      heapChangeBytes: last.heapBytes - beforeHeap,
    },
  };
}

export function summarize(
  launches: LaunchSample[],
  usage: Awaited<ReturnType<typeof measureUsage>>,
  candidate: string,
  format: 'appimage' | 'portable' | 'installed' | 'unpacked',
) {
  const startup = {
    sidebarMs: distribution(launches.map((entry) => entry.sidebarMs)),
    settingsMs: distribution(launches.map((entry) => entry.settingsMs)),
    encodedBytes: distribution(launches.map((entry) => entry.payload.encodedBytes)),
    decodedBytes: distribution(launches.map((entry) => entry.payload.decodedBytes)),
    javascriptBytes: distribution(launches.map((entry) => entry.payload.javascriptBytes)),
    resources: distribution(launches.map((entry) => entry.payload.resources)),
  };
  const metrics = {
    settingsMs: startup.settingsMs.p95,
    payloadBytes: startup.encodedBytes.p95,
    idleCpuPercent: usage.idle.cpuPercent.p95,
    idleRssBytes: usage.idle.rssBytes.p95,
    conversationRssBytes: usage.conversation.rssBytes.p95,
    conversationHeapBytes: usage.conversation.heapBytes.p95,
    sessionMs: usage.sessionMs.p95,
    briefMs: usage.briefMs.p95,
    briefSwitchMs: usage.briefSwitchMs.p95,
    sessionSwitchMs: usage.sessionSwitchMs.p95,
    executableBytes: usage.inventory.executableBytes,
    runtimeBytes: usage.inventory.runtimeBytes,
  };
  return {
    candidate,
    platform: process.platform,
    arch: process.arch,
    format,
    startup,
    ...usage,
    metrics,
    switchTargets: {
      p95Ms: 150,
      brief: metrics.briefSwitchMs <= 150,
      session: metrics.sessionSwitchMs <= 150,
    },
  };
}

type Report = ReturnType<typeof summarize>;

export function checkBudgets(current: Report, baseline?: Report) {
  const limits: Partial<Report['metrics']> = { settingsMs: startupLimit };
  if (current.platform === 'linux' && current.arch === 'x64') {
    if (current.format === 'appimage') limits.executableBytes = 330 * 1024 * 1024;
    limits.runtimeBytes = 704 * 1024 * 1024;
  }
  if (baseline) {
    assert(
      current.platform === baseline.platform &&
        current.arch === baseline.arch &&
        current.format === baseline.format &&
        current.startup.settingsMs.count === baseline.startup.settingsMs.count &&
        current.conversation.requestedSeconds === baseline.conversation.requestedSeconds &&
        current.conversation.completedTurns === baseline.conversation.completedTurns &&
        current.navigation.intervalMs === baseline.navigation?.intervalMs &&
        current.sessionMs.count === baseline.sessionMs.count &&
        current.briefMs.count === baseline.briefMs.count &&
        current.sessionSwitchMs.count === baseline.sessionSwitchMs?.count &&
        current.briefSwitchMs.count === baseline.briefSwitchMs?.count,
      'A baseline must use the same platform, package format and workload',
    );
    for (const metric of Object.keys(current.metrics) as (keyof Report['metrics'])[]) {
      const value: number = baseline.metrics[metric];
      assert(Number.isFinite(value) && value >= 0, 'Invalid performance baseline');
      const allowance =
        metric === 'idleCpuPercent'
          ? Math.max(2, value * 0.5)
          : value * (metric.endsWith('Bytes') ? 0.25 : 0.5);
      limits[metric] = Math.min(limits[metric] ?? Infinity, value + allowance);
    }
  }
  const failed = (Object.keys(limits) as (keyof Report['metrics'])[]).filter(
    (metric) => current.metrics[metric] > (limits[metric] ?? Infinity),
  );
  return { limits, failed };
}
