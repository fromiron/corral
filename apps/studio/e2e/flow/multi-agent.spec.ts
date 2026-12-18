import { defaultReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { investigation } from '../playbook.ts';
import { expect, test } from '../server/harness.ts';
import { activityBar, activityLine, requestBox } from '../workbench.ts';
import { countVisibleLabels, waitForStill } from './probe.ts';
import {
  checkChrome,
  checkLabels,
  hold,
  measure,
  msg,
  note,
  nothingWaiting,
  shot,
} from './scene.ts';

const BRANCHES = [
  { label: 'Sources for part 1', brief: 'Find primary sources for part 1.', name: 'Investigator' },
  { label: 'Sources for part 2', brief: 'Find primary sources for part 2.', name: 'Investigator' },
] as const;

/** The held first reply of each branch, by task; set before each run of the scene. */
let gates = new Map<string, ReturnType<typeof hold>>();

async function startInvestigation(page: Page) {
  return page.evaluate(async (playbook) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const call = async (path: string, body: unknown) => {
      const response = await fetch(`/api/v1${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`setup ${path}: ${response.status}`);
      return response.json();
    };
    const { session } = await call('/sessions', {
      projectId: 'default',
      title: 'Parallel investigations',
    });
    const started = await call('/runs', {
      schemaVersion: '0.1',
      commandId: 'flow-investigations',
      sessionId: session.sessionId,
      mode: 'mock',
      choice: { modelProfile: 'model-a' },
      playbook,
      brief: 'Check the two sources.',
    });
    return { sessionId: session.sessionId as string, runId: started.runId as string };
  }, investigation);
}

test.use({
  agentReply: {
    reply: defaultReply,
    beforeReply: async (turn, input) => {
      const assignment = input.assignment;
      if (assignment.kind !== 'delegated') return;
      const task = BRANCHES.find((b) => b.brief === assignment.brief);
      const gate = task && gates.get(task.label);
      if (turn !== 1 || !gate) return;
      gate.reach();
      await gate.opened;
    },
  },
});

for (const reduced of [false, true]) {
  const SCENE = reduced ? 'multi-agent-reduced-motion' : 'multi-agent';
  test(`② two investigators at once: the bar names none on screen, joins in two presses, and each finishing moves nothing${reduced ? ', reduced motion' : ''}`, async ({
    page,
    corral,
  }) => {
    test.setTimeout(180_000);
    gates = new Map(BRANCHES.map((branch) => [branch.label, hold()]));
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
      await corral.open('/');
      const { sessionId, runId } = await startInvestigation(page);
      const projection = () => corral.server.coordinator.getSnapshot(runId).projection;
      const executionOf = (label: string) => {
        const p = projection();
        return (
          Object.values(p.executions).find((e) => p.tasks[e.taskId]?.label === label)
            ?.executionId ?? ''
        );
      };
      const state = (node: string) => projection().executions[executionOf(node)]?.status;
      // Both investigators work at once, each held at its first reply.
      await Promise.all(BRANCHES.map((branch) => gates.get(branch.label)?.reached));
      await corral.open(`/sessions/${sessionId}`);
      await expect(page.locator('[data-chat-item]').first()).toBeVisible();
      await waitForStill(page);
      for (const branch of BRANCHES) expect(state(branch.label)).toBe('active');
      await checkLabels(page, SCENE, 'three working');
      await shot(page, SCENE, 'three-working');

      // The closed bar names no role whose state is on screen. The run row's log is closed at
      // first; opened by the keyboard, it shows each role's row with its state.
      const sayings: unknown[] = [];
      const barSays = async (where: string) => {
        const visible = Object.keys((await countVisibleLabels(page)).labels);
        const closed = (await activityLine(page).innerText()).trim();
        const said = BRANCHES.map((branch) => ({
          name: branch.name,
          onScreen: visible.includes(`execution:${executionOf(branch.label)}`),
          named: closed.includes(branch.name),
        }));
        sayings.push({ where, closed, visible, said });
        for (const role of said)
          if (role.onScreen)
            expect
              .soft(role.named, `${SCENE} ${where}: ${role.name} is on screen and on the bar`)
              .toBe(false);
        return said;
      };
      await barSays('log closed');
      const head = page.locator('[data-chat-part="head"] button[aria-expanded]').first();
      await head.focus();
      await page.keyboard.press('Enter');
      await expect(head).toHaveAttribute('aria-expanded', 'true');
      await waitForStill(page);
      const opened = await barSays('log open');
      note(SCENE, 'closed bar', sayings);
      expect(opened.filter((role) => role.onScreen)).toHaveLength(BRANCHES.length);
      await checkLabels(page, SCENE, 'log open');
      await shot(page, SCENE, 'log-open');

      // Join a role from the bar in two presses: open the panel, then its Join.
      const bar = activityBar(page);
      const toggle = bar.locator('[data-activity-toggle]');
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      // A row for each working role.
      await expect(bar.locator('[data-activity-role]')).toHaveCount(BRANCHES.length + 1);
      await checkLabels(page, SCENE, 'panel open');
      const target = BRANCHES[1];
      const join = bar
        .locator(`[data-activity-role="${executionOf(target.label)}"]`)
        .getByRole('button', {
          name: msg('Activity.joinRole', { name: `${target.name} · ${target.label}` }),
          exact: true,
        });
      await join.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-slot="composer-target"]').first()).toContainText(
        target.name,
      );
      await expect(
        bar.locator(`[data-activity-role="${executionOf(target.label)}"]`),
      ).toContainText(msg('Activity.joinTarget'));
      await expect(requestBox(page)).toBeFocused();
      await shot(page, SCENE, 'joined');
      // The panel closes again before the roles finish.
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await waitForStill(page);

      // The roles finish one at a time.
      for (const [index, branch] of BRANCHES.entries()) {
        const last = index === BRANCHES.length - 1;
        await measure(page, SCENE, `${index + 1}-finishes`, async () => {
          gates.get(branch.label)?.open();
          await expect.poll(() => state(branch.label), { timeout: 30_000 }).toBe('succeeded');
          if (last)
            await expect.poll(() => projection().status, { timeout: 30_000 }).toBe('succeeded');
        });
        await checkLabels(page, SCENE, `${branch.label} finished`);
      }
      await checkChrome(page, SCENE, 'end');
      await shot(page, SCENE, 'end');
      nothingWaiting(corral.server.coordinator, SCENE);
      expect(corral.errors).toEqual([]);
    } finally {
      for (const gate of gates.values()) gate.open();
    }
  });
}
