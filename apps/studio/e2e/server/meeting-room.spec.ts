import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { fauxAssistantMessage } from '@corral/server/testing';
import { Gate, simulatedReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { waitForStill } from '../flow/probe.ts';
import {
  chooseRecipients,
  decisionPanel,
  decisionStrip,
  lane,
  meetingStage,
  recipients,
  takeNotes,
} from '../meetings.ts';
import {
  chooseModel,
  closeSettings,
  newConversation,
  openSettings,
  requestBox,
} from '../workbench.ts';
import { expect, type Harness, test } from './harness.ts';

// only model replies are simulated. Creation, conversation, decisions and handoffs
// use the production Studio, HTTP API, persisted session and Coordinator.
test.use({
  agentReply: {
    reply: (_turn, input) => {
      if (input.agent.name !== 'Secretary')
        return input.agent.name === 'Builder'
          ? 'Keep the API, but measure latency before release.'
          : 'Keep one service and preserve the API.';
      const brief = input.inputs.map((item) => item.text).join('\n');
      const roundId = /Message 1 \[roundId=([^\]]+)\]/.exec(brief)?.[1];
      if (!roundId) throw new Error('Secretary needs the actual prior round reference.');
      return JSON.stringify({
        issues: ['Whether to split the service'],
        claims: [{ roundId, participantId: 'p1', text: 'Keep one service.' }],
        agreements: [
          {
            text: 'Preserve the API.',
            supporters: [
              { roundId, participantId: 'p1' },
              { roundId, participantId: 'p2' },
            ],
          },
        ],
        remainingDissent: [
          { roundId, participantId: 'p2', text: 'Measure latency before release.' },
        ],
        unverifiedFacts: ['Production latency has not been measured.'],
        candidates: [
          {
            candidateId: 'measure',
            content: {
              goal: 'Validate the existing service',
              scope: ['API compatibility'],
              excludedScope: ['UI redesign'],
              acceptanceCriteria: ['Existing clients still work'],
              remainingDissent: ['Builder requires latency measurements before release.'],
              evidence: ['The participants discussed the existing API.'],
              risks: ['Latency is unknown'],
              actions: ['Measure latency', 'Publish the result'],
              rejectedAlternatives: ['Split services immediately'],
            },
          },
        ],
      });
    },
  },
});

async function createMeeting(page: Page, corral: Harness, development = true) {
  await page.goto(`${corral.server.url}/projects/default`);
  await page.getByRole('button', { name: 'New meeting', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
  await dialog
    .getByLabel('Meeting name', { exact: true })
    .fill(development ? 'Release discussion' : 'Dinner chat');
  if (development)
    await dialog.getByRole('button', { name: 'Apply development roles', exact: true }).click();
  await dialog.getByRole('button', { name: 'Remove participant 3', exact: true }).click();
  if (development) {
    await chooseModel(page, 'Participant 1 model', 'Simulation B');
    await expect(
      dialog.getByRole('button', { name: 'Participant 1 model: Simulation B', exact: true }),
    ).toBeVisible();
  }
  await dialog.getByRole('button', { name: 'Create meeting', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions\/session_/);
  await expect(page.getByRole('textbox', { name: 'Meeting message' })).toBeVisible();
  return new URL(page.url()).pathname.split('/').at(-1) ?? '';
}

async function meeting(page: Page, id: string): Promise<MeetingView> {
  const response = await page.request.get(
    new URL(`/api/v1/sessions/${id}/meeting`, page.url()).href,
  );
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function session(page: Page, id: string): Promise<WorkSession> {
  const response = await page.request.get(new URL(`/api/v1/sessions/${id}`, page.url()).href);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function listHandoffs(page: Page, id: string): Promise<MeetingHandoffReceipt[]> {
  const response = await page.request.get(
    new URL(`/api/v1/sessions/${id}/meeting-handoffs`, page.url()).href,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()).handoffs;
}

function commitProject(source: string) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.test', ...args], {
      cwd: source,
    });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'base');
}

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Meeting message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function finishReplies(page: Page, id: string, index: number) {
  await expect
    .poll(async () =>
      (await meeting(page, id)).rounds[index]?.answers.every(
        (answer) => answer.status === 'answered',
      ),
    )
    .toBe(true);
  await expect(page.getByRole('button', { name: 'Stop answering', exact: true })).toHaveCount(0);
}

/** A question both participants answered, and the minutes the secretary wrote about it. */
async function writeMinutes(page: Page, id: string) {
  await send(page, 'Should we split the service?');
  await finishReplies(page, id, 0);
  await takeNotes(page);
  await finishReplies(page, id, 1);
  await expect
    .poll(async () => (await meeting(page, id)).minutes?.[0]?.document?.candidates.length)
    .toBe(1);
}

/** The sheet that hands the decisions over, opened from the panel. */
async function openHandoff(page: Page) {
  await decisionPanel(page).getByRole('button', { name: 'Hand off to work', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Hand off to work', exact: true });
  await expect(sheet).toBeVisible();
  return sheet;
}

test('role and secretary selection survive reopening without more calls', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const id = await createMeeting(page, corral);
  expect((await meeting(page, id)).config.participants[0]?.modelProfile).toBe('model-b');
  expect(corral.server.coordinator.listRuns()).toHaveLength(0);
  await send(page, 'Should we split the service?');
  await finishReplies(page, id, 0);
  const conversation = page.getByTestId('chat-timeline');
  await expect(conversation.getByRole('article')).toHaveCount(2);
  const first = await meeting(page, id);
  for (const [index, answer] of first.rounds[0]!.answers.entries())
    await expect(conversation.getByRole('article').nth(index)).toHaveAttribute(
      'aria-label',
      first.config.participants.find(
        (participant) => participant.participantId === answer.participantId,
      )!.name,
    );
  await page.screenshot({ path: test.info().outputPath('meeting-room-desktop.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  await send(page, '@Builder clarify the measurement');
  await finishReplies(page, id, 1);
  await expect(conversation.getByRole('article')).toHaveCount(3);
  await expect(conversation.getByRole('article').last()).toHaveAttribute('aria-label', 'Builder');
  await page.screenshot({ path: test.info().outputPath('meeting-room-narrow.png') });
  // The participants sit behind the input; the keyboard alone chooses the secretary there.
  await expect(recipients(page, 'Auto')).toBeVisible();
  const secretary = page
    .getByRole('toolbar', { name: 'Choose recipients', exact: true })
    .getByRole('button', { name: /^Secretary/ });
  await secretary.focus();
  await page.keyboard.press('Space');
  await expect(secretary).toHaveAttribute('aria-pressed', 'true');
  await expect(recipients(page, 'Secretary')).toBeVisible();
  // One pressed by the keyboard keeps the focus.
  await expect(secretary).toBeFocused();
  await send(page, 'Record the remaining disagreement');
  await finishReplies(page, id, 2);
  await expect(
    conversation.getByText('Draft to hand off: Validate the existing service'),
  ).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('meeting-room-minutes.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const runs = corral.server.coordinator.listRuns().map((run) => run.runId);
  await page.reload();
  await expect(page.getByText('Record the remaining disagreement', { exact: true })).toBeVisible();
  expect(corral.server.coordinator.listRuns().map((run) => run.runId)).toEqual(runs);
  expect((await meeting(page, id)).rounds).toHaveLength(3);
  expect(corral.errors).toEqual([]);
});

test.describe('general chat', () => {
  test.use({
    agentReply: {
      reply: (_turn, input) => {
        const brief = input.inputs.map((item) => item.text).join('\n');
        const latest = [...brief.matchAll(/Message \d+ \[roundId=[^\]]+\] — Person: ([^\n]*)/g)].at(
          -1,
        )?.[1];
        if (input.agent.name === 'Secretary') {
          const roundId = /Message 1 \[roundId=([^\]]+)\]/.exec(brief)?.[1];
          if (!roundId) throw new Error('The secretary needs the dinner conversation.');
          return JSON.stringify({
            issues: ['Choosing a light dinner'],
            claims: [{ roundId, participantId: 'p1', text: 'Initially suggested kimchi stew.' }],
            agreements: [],
            remainingDissent: [],
            unverifiedFacts: [],
            candidates: [],
          });
        }
        if (latest === 'What should I eat for dinner?')
          return input.agent.name === 'Participant 1'
            ? 'I would have kimchi stew.'
            : 'I would have potato soup.';
        if (latest === '@Participant 2 Why potato soup?') {
          if (
            !brief.includes('I would have kimchi stew.') ||
            !brief.includes('I would have potato soup.')
          )
            throw new Error('The follow-up must include both earlier opinions.');
          return 'Potato soup is filling and easy to share.';
        }
        if (latest === 'I want something light today.') {
          if (
            !brief.includes('Why potato soup?') ||
            !brief.includes('Potato soup is filling and easy to share.')
          )
            throw new Error('The preference must follow the earlier question and explanation.');
          return input.agent.name === 'Participant 1'
            ? 'Then I would choose tofu soup.'
            : 'I would switch to a light vegetable soup.';
        }
        throw new Error(`Unexpected chat message: ${latest}`);
      },
    },
  });
  test('default participants continue an everyday conversation before any requested minutes', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral, false);
    expect((await meeting(page, id)).config.participants).toMatchObject([
      { name: 'Participant 1', prompt: '', modelProfile: 'model-a' },
      { name: 'Participant 2', prompt: '', modelProfile: 'model-b' },
    ]);
    const conversation = page.getByTestId('chat-timeline');
    // Nothing is noted until someone asks for it.
    const panel = decisionPanel(page);
    await expect(panel).toContainText('Nothing noted yet');
    await expect(page.getByRole('button', { name: /rebuttal|round/i })).toHaveCount(0);
    await send(page, 'What should I eat for dinner?');
    await finishReplies(page, id, 0);
    await expect(
      conversation.getByRole('article', { name: 'Participant 1', exact: true }),
    ).toContainText('I would have kimchi stew.');
    await expect(
      conversation.getByRole('article', { name: 'Participant 2', exact: true }),
    ).toContainText('I would have potato soup.');

    await send(page, '@Participant 2 Why potato soup?');
    await finishReplies(page, id, 1);
    await expect(conversation.getByRole('article')).toHaveCount(3);
    await expect(conversation.getByRole('article').last()).toContainText(
      'Potato soup is filling and easy to share.',
    );

    await send(page, 'I want something light today.');
    await finishReplies(page, id, 2);
    await expect(
      conversation.getByRole('article', { name: 'Participant 1', exact: true }).last(),
    ).toContainText('Then I would choose tofu soup.');
    await expect(
      conversation.getByRole('article', { name: 'Participant 2', exact: true }).last(),
    ).toContainText('I would switch to a light vegetable soup.');
    // Answering again releases the earlier answer bodies; the meeting still reads them.
    await page.reload();
    await expect(
      conversation.getByRole('article', { name: 'Participant 1', exact: true }).first(),
    ).toContainText('I would have kimchi stew.');
    await expect(
      conversation.getByRole('article', { name: 'Participant 2', exact: true }).first(),
    ).toContainText('I would have potato soup.');
    await expect(panel).toContainText('Nothing noted yet');
    await expect(conversation.getByText('Wrote the minutes')).toHaveCount(0);
    expect(corral.server.coordinator.listRuns()).toHaveLength(5);

    await takeNotes(page);
    await finishReplies(page, id, 3);
    // Where the secretary says it wrote the minutes, they open for reading.
    await panel.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(panel).toBeHidden();
    await conversation.getByRole('button', { name: /Wrote the minutes/ }).click();
    await expect(panel).toBeVisible();
    await panel.getByText(/^Full minutes/).click();
    await expect(
      panel.getByText('Initially suggested kimchi stew.', { exact: true }),
    ).toBeVisible();
    expect((await meeting(page, id)).minutes?.[0]?.document?.candidates).toEqual([]);
    expect(corral.server.coordinator.listRuns()).toHaveLength(6);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('a long cross-review', () => {
  let review = new Gate();
  test.use({
    agentReply: {
      beforeReply: async (_, input) => {
        if (input.agent.name === 'Builder' && input.agent.prompt.includes('NO_CHANGE'))
          await review.wait();
      },
      reply: simulatedReply,
    },
  });
  test.beforeEach(() => {
    review = new Gate();
  });
  test.afterEach(() => {
    review.open();
  });
  test('preserves the draft, sealed review and separate follow-up across navigation and reload', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral);
    const url = page.url();
    const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
    const draft = '@Architect Check delivery dates separately';
    const activity = page.getByTestId('activity-bar');
    await chooseRecipients(page, 'Answer together');
    await send(page, 'Evaluate the plan');
    await expect(activity).toContainText('1 of 2 answered');
    await expect
      .poll(async () => {
        const view = await meeting(page, id);
        const answers = view.rounds[1]?.answers ?? [];
        return Object.fromEntries(
          answers.map((a) => [
            view.config.participants.find((p) => p.participantId === a.participantId)?.name,
            a.status,
          ]),
        );
      })
      .toEqual({ Architect: 'answered', Builder: 'running' });
    const before = (await meeting(page, id)).rounds[1]!;
    expect(before.answers).toHaveLength(2);
    for (const answer of before.answers) {
      expect(answer.text).toBeNull();
      expect(answer.startedAt).toBeTruthy();
    }
    await box.fill(draft);
    await page.goto(new URL('/projects/default', url).href);
    await expect(page.getByRole('button', { name: 'New meeting', exact: true })).toBeVisible();
    await page.goto(url);
    await expect(box).toHaveValue(draft);
    await page.reload();
    await expect(box).toHaveValue(draft);
    await expect(activity).toContainText('1 of 2 answered');
    const after = (await meeting(page, id)).rounds[1]!;
    expect(after.answers).toEqual(before.answers);
    const shortcut = activity.getByRole('button', { name: 'Read independent analysis' });
    await shortcut.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Analysis and reviews' });
    await expect(dialog.getByRole('tab', { name: 'Independent analysis' })).toBeFocused();
    await expect(dialog.getByRole('tab', { name: 'Cross-review' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(shortcut).toBeFocused();
    await activity.getByRole('button', { name: 'Activity details' }).click();
    await expect(shortcut).toHaveCount(0);
    const details = page.getByRole('region', { name: 'Activity details', exact: true });
    await expect(details.getByText('Cross-review', { exact: true })).toBeVisible();
    await expect(details).toContainText('Simulation B');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Stop answering', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'View Independent analysis' }).press('Enter');
    await expect(dialog).toContainText('preliminary responses');
    await expect(dialog.getByRole('tab', { name: 'Cross-review' })).toHaveCount(0);
    await expect(dialog.getByRole('tab', { name: 'Compare stages' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(box).toHaveValue(draft);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText('Replies after the team answer')).toBeVisible();
    expect(corral.server.coordinator.listRuns()).toHaveLength(4);
    review.open();
    await expect(page.locator('[data-team-result]')).toHaveCount(1);
    await finishReplies(page, id, 3);
    const final = await meeting(page, id);
    expect(final.rounds.map((r) => r.kind)).toEqual(['all', 'review', 'synthesis', 'mention']);
    expect(final.rounds[3]?.message).toBe(draft);
    expect(corral.server.coordinator.listRuns()).toHaveLength(6);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('project and sidebar collaboration status', () => {
  const reviews = new Map(['Architect', 'Builder'].map((name) => [name, new Gate()]));
  test.use({
    agentReply: {
      beforeReply: async (_, input) => {
        if (input.agent.prompt.includes('NO_CHANGE')) await reviews.get(input.agent.name)?.wait();
      },
      reply: (turn, input) =>
        input.agent.name === 'Secretary'
          ? 'Invalid verification report'
          : simulatedReply(turn, input),
    },
  });
  test('shows work until the last reviewer finishes and reports the invalid synthesis in both lists', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral);
    const sidebar = page.getByTestId('app-sidebar').locator(`[data-session-row="${id}"]`);
    const project = page.locator(`[data-session-row="${id}"] [data-session-kind="meeting"]`);
    try {
      await chooseRecipients(page, 'Answer together');
      await page.getByRole('button', { name: 'Verify evidence', exact: true }).click();
      await send(page, 'Check the plan');
      await expect
        .poll(async () => (await meeting(page, id)).rounds[1]?.answers.map((a) => a.status))
        .toEqual(['running', 'running']);
      const view = await meeting(page, id);
      const lastId = view.rounds[1]!.participantIds[1];
      const lastName = view.config.participants.find((p) => p.participantId === lastId)!.name;
      reviews.get(lastName)!.open();
      await expect(page.getByTestId('activity-bar')).toContainText('1 of 2 answered');
      await expect
        .poll(async () => (await meeting(page, id)).rounds[1]?.answers.map((a) => a.status))
        .toEqual(['running', 'answered']);
      await page.goto(`${corral.server.url}/projects/default`);
      await expect(sidebar.locator('[data-presence="working"]')).toBeVisible();
      await expect(
        page.getByRole('list', { name: /In progress/ }).filter({ has: project }),
      ).toBeVisible();
    } finally {
      for (const gate of reviews.values()) gate.open();
    }
    await expect
      .poll(async () => (await meeting(page, id)).rounds[2]?.answers[0]?.status)
      .toBe('failed');
    await expect(sidebar.locator('[data-presence="failed"]')).toBeVisible();
    await expect(project).toContainText('Failed');
    await expect(project).toContainText('5 runs');
    expect(corral.server.coordinator.listRuns()).toHaveLength(5);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('reading a long analysis during synthesis', () => {
  const combining = new Gate();
  test.use({
    agentReply: {
      beforeReply: async (_, input) => {
        if (input.agent.name === 'Secretary') await combining.wait();
      },
      reply: (_, input) =>
        input.agent.name === 'Secretary'
          ? 'The proposal needs a second review.'
          : input.agent.prompt.includes('NO_CHANGE')
            ? input.agent.name === 'Builder'
              ? '변경 없음'
              : 'NO_CHANGE'
            : '## Capacity\n\n' + 'The room has two seats left.\n\n'.repeat(60),
    },
  });
  test.afterEach(() => combining.open());
  test('the conclusion does not move the reader or its focus', async ({ page, corral }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral);
    await chooseRecipients(page, 'Answer together');
    await send(page, 'Assess the venue');
    await expect
      .poll(async () => (await meeting(page, id)).rounds[2]?.answers[0]?.status)
      .toBe('running');
    const activity = page.getByTestId('activity-bar');
    await expect(activity.getByRole('button', { name: 'Read cross-review' })).toBeVisible();
    await activity.getByRole('button', { name: 'Activity details' }).click();
    await page.getByRole('button', { name: 'View Independent analysis' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Analysis and reviews' });
    const panel = dialog.getByRole('tabpanel', { name: 'Independent analysis' });
    const comparison = dialog.getByRole('tabpanel', { name: 'Compare stages' });
    const readBuilder = dialog
      .getByRole('tabpanel', { name: 'Cross-review' })
      .getByRole('button', { name: 'Read Builder’s independent analysis' });
    const tab = dialog.getByRole('tab', { name: 'Independent analysis' });
    await expect(tab).toBeFocused();
    await panel.hover();
    await page.mouse.wheel(0, 600);
    const position = () => panel.evaluate((node) => node.scrollTop);
    await expect.poll(position).toBeGreaterThan(0);
    const before = await position();
    await expect(panel.getByRole('heading', { name: 'Capacity' }).first()).toBeAttached();
    combining.open();
    await expect(dialog).toContainText('The team conclusion is ready.');
    await expect(tab).toBeFocused();
    expect(await position()).toBe(before);
    await dialog.getByRole('tab', { name: 'Cross-review' }).click();
    await expect(dialog.getByText('Review complete · No further comment')).toHaveCount(2);
    await readBuilder.press('Enter');
    const author = panel.getByRole('heading', { name: 'Builder', exact: true });
    await expect(author).toBeFocused();
    await expect(author).toBeInViewport();
    const cards = panel.getByRole('article');
    const sideBySide = async () =>
      cards.evaluateAll(([a, b]) => {
        const left = a?.getBoundingClientRect();
        const right = b?.getBoundingClientRect();
        return left && right && left.right <= right.left;
      });
    await expect.poll(sideBySide).toBe(true);
    await dialog.getByRole('button', { name: 'Stacked' }).press('Enter');
    await expect.poll(sideBySide).toBe(false);
    await dialog.getByRole('button', { name: 'One at a time' }).press('Enter');
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('Builder');
    await dialog.getByRole('tab', { name: 'Compare stages' }).click();
    const combined = comparison.getByRole('article');
    await expect(combined).toContainText('Review complete · No further comment');
    await expect(combined).toContainText('The room has two seats left.');
    await dialog.getByRole('button', { name: 'Side by side' }).click();
    const pair = combined.getByRole('heading', { level: 4 });
    await expect(pair).toHaveCount(2);
    const split = () =>
      pair.evaluateAll(
        ([a, b]) => a && b && a.getBoundingClientRect().right <= b.getBoundingClientRect().left,
      );
    await expect.poll(split).toBe(true);
    const desktop = page.viewportSize() ?? { width: 1280, height: 800 };
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(split).toBe(false);
    const selected = dialog.getByRole('tab', { selected: true });
    const checkTab = async (name: string) => {
      await expect(selected).toHaveAccessibleName(name);
      await expect(selected).toHaveText(name, { useInnerText: true });
      await expect(selected).toBeInViewport({ ratio: 0.99 });
    };
    await checkTab('Compare stages');
    for (const [direction, name] of [
      ['ArrowLeft', 'Cross-review'],
      ['ArrowLeft', 'Independent analysis'],
      ['ArrowRight', 'Cross-review'],
      ['ArrowRight', 'Compare stages'],
    ] as const) {
      await selected.press(direction);
      await checkTab(name);
    }
    await expect(dialog.getByRole('button', { name: 'Side by side' })).toHaveCount(0);
    await expect
      .poll(() => dialog.evaluate((node) => node.scrollWidth <= node.clientWidth))
      .toBe(true);
    await expect(combined.getByRole('heading', { name: 'Builder', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 740 });
    await dialog.getByRole('tab', { name: 'Cross-review' }).press('Enter');
    await readBuilder.press('Enter');
    await expect(author).toBeFocused();
    await checkTab('Independent analysis');
    await dialog.getByRole('tab', { name: 'Compare stages' }).press('Enter');
    await checkTab('Compare stages');
    await page.setViewportSize(desktop);
    await expect.poll(split).toBe(true);
    await dialog.getByRole('button', { name: 'Architect · Simulation B', exact: true }).click();
    await expect(combined).toContainText('Architect');
    await expect(combined).not.toContainText('Builder');
    await dialog.getByRole('button', { name: 'Go to conclusion' }).press('Enter');
    await expect(page.locator('[data-team-result]')).toBeFocused();
    expect(corral.errors).toEqual([]);
  });
});

test.describe('active meeting', () => {
  let replies = new Gate();
  test.use({
    agentReply: { reply: () => 'A considered answer.', beforeReply: () => replies.wait() },
  });
  test.beforeEach(() => {
    replies = new Gate();
  });
  test.afterEach(() => {
    replies.open();
  });
  test('posts several messages during a reply and stops active and pending speakers', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral);
    await send(page, 'Take time to consider this');
    await expect(page.getByRole('button', { name: 'Stop answering', exact: true })).toBeVisible();
    await send(page, '@Architect original follow-up');
    await expect(
      page.getByTestId('chat-timeline').getByText('@Architect original follow-up', { exact: true }),
    ).toBeVisible();
    await send(page, '@Builder another follow-up');
    await expect(
      page.getByTestId('chat-timeline').getByText('@Builder another follow-up', { exact: true }),
    ).toBeVisible();
    expect((await meeting(page, id)).queued).toBeNull();
    expect(corral.server.coordinator.listRuns()).toHaveLength(2);
    const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
    const stop = page
      .locator('[data-slot="composer-host"]')
      .getByRole('button', { name: 'Stop answering', exact: true });
    await expect(stop).toBeEnabled();
    const stopX = await stop.evaluate((el) => el.getBoundingClientRect().x);
    await box.fill('Still able to type');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    expect(await stop.evaluate((el) => el.getBoundingClientRect().x)).toBe(stopX);
    const activity = page.getByTestId('activity-bar');
    await expect(activity.getByRole('button', { name: /^Stop/ })).toHaveCount(0);
    await expect(page.getByTestId('composer-stop')).toHaveCount(1);
    await stop.click();
    replies.open();
    await expect
      .poll(async () => (await meeting(page, id)).rounds.every((round) => !round.active))
      .toBe(true);
    await page.reload();
    expect((await meeting(page, id)).rounds.map((round) => round.message)).toEqual([
      'Take time to consider this',
      '@Architect original follow-up',
      '@Builder another follow-up',
    ]);
    expect(corral.server.coordinator.listRuns()).toHaveLength(2);
    expect(corral.errors).toEqual([]);
  });
});

test.describe('agent mentions', () => {
  test.use({
    agentReply: {
      reply: (_turn, input) =>
        input.agent.name === 'Architect'
          ? '@Builder what do you think about soup?'
          : 'Soup sounds good to me.',
    },
  });
  test('an agent tag gets a reply without another human message', async ({ page, corral }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral);
    await send(page, '@Architect suggest dinner and ask Builder');
    await expect(
      page.getByTestId('chat-timeline').getByText('Soup sounds good to me.', { exact: true }),
    ).toBeVisible();
    const view = await meeting(page, id);
    expect(view.rounds).toHaveLength(2);
    expect(view.rounds[1]?.replyTo?.participantId).toBe('p1');
    expect(view.rounds[1]?.message).toBeNull();
    expect(corral.server.coordinator.listRuns()).toHaveLength(2);
    await page.reload();
    await expect(
      page.getByTestId('chat-timeline').getByText('Soup sounds good to me.', { exact: true }),
    ).toBeVisible();
    expect(corral.server.coordinator.listRuns()).toHaveLength(2);
    expect(corral.errors).toEqual([]);
  });
});

test('minutes retain dissent, and only the person rules on them and hands a decision over', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const id = await createMeeting(page, corral);
  await writeMinutes(page, id);
  const before = await meeting(page, id);
  expect(before.minutes?.[0]?.document?.remainingDissent[0]?.text).toBe(
    'Measure latency before release.',
  );
  expect(before.decisions ?? []).toEqual([]);
  expect(before.board?.cardDispositions ?? []).toEqual([]);
  // The dissent stays open and the unmeasured fact is one to check, whatever the draft says.
  await expect(lane(page, 'decide')).toContainText('Measure latency before release.');
  await expect(lane(page, 'verify')).toContainText('Production latency has not been measured.');
  await expect(lane(page, 'agreed')).toContainText('Preserve the API.');

  const sheet = await openHandoff(page);
  const goal = sheet.getByRole('textbox', { name: 'What to do', exact: true });
  await expect(goal).toHaveValue('Validate the existing service');
  await expect(sheet.locator('[data-handoff-lines="undecided"]')).toContainText(
    'Measure latency before release.',
  );
  await goal.fill('Measure before releasing');
  await sheet.getByText('Options', { exact: true }).click();
  await sheet.getByRole('button', { name: 'Hand off as draft', exact: true }).click();
  await expect(sheet).toBeHidden();
  const { decisions } = await meeting(page, id);
  expect(decisions).toHaveLength(1);
  expect(decisions?.[0]?.content).toMatchObject({
    goal: 'Measure before releasing',
    acceptanceCriteria: ['Existing clients still work'],
    actions: ['Measure latency', 'Publish the result'],
    remainingDissent: [
      'Measure latency before release.',
      'Production latency has not been measured.',
    ],
  });
  await expect(lane(page, 'work')).toContainText('Draft saved');
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);

  // On a narrow screen the panel covers the conversation and closes back to it, without a drawer.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', 'chat');
  await decisionStrip(page).click();
  await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', 'over');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const agreed = lane(page, 'agreed');
  const settled = lane(page, 'settled');
  await agreed.getByRole('listitem').filter({ hasText: 'Preserve the API.' }).hover();
  await agreed.getByRole('button', { name: 'Leave out “Preserve the API.”', exact: true }).click();
  await expect(settled).toContainText('Left out');
  await expect.poll(async () => (await meeting(page, id)).board?.cardDispositions.length).toBe(1);
  await settled.getByRole('button', { name: 'Undo “Preserve the API.”', exact: true }).click();
  await expect(agreed).toContainText('Preserve the API.');
  await expect(settled).toHaveCount(0);
  await expect.poll(async () => (await meeting(page, id)).board?.cardDispositions).toEqual([]);
  await page.reload();
  await decisionStrip(page).click();
  await expect(lane(page, 'work')).toContainText('Draft saved');
  await expect(lane(page, 'decide')).toContainText('Measure latency before release.');
  expect((await meeting(page, id)).decisions).toHaveLength(1);
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);
  expect(corral.errors).toEqual([]);
});

test('handoffs preserve existing input and start work only when requested', async ({
  page,
  corral,
}) => {
  test.setTimeout(60_000);
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const targetId = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  await requestBox(page).fill('Keep my unsent request');
  const id = await createMeeting(page, corral);
  await writeMinutes(page, id);
  const handoffs = () => listHandoffs(page, id);
  const sheet = await openHandoff(page);
  const goal = sheet.getByRole('textbox', { name: 'What to do', exact: true });
  const start = sheet.getByRole('button', { name: 'Start work', exact: true });
  await goal.fill('Measure before releasing');
  await sheet.getByText('Options', { exact: true }).click();
  await sheet.getByRole('combobox', { name: 'Target conversation', exact: true }).click();
  // Untitled conversations read alike, so the value pins the target.
  await page
    .getByRole('option')
    .and(page.locator(`[data-value="${targetId}"]`))
    .click();
  await start.click();
  // The target holds unsent words: the handoff waits there as a draft, and nothing runs.
  await expect.poll(async () => (await handoffs())[0]?.state).toBe('drafted');
  await expect(sheet).toBeHidden();
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);
  await page.goto(`${corral.server.url}/sessions/${targetId}`);
  await expect(requestBox(page)).toHaveValue('Keep my unsent request');
  await expect(
    page
      .getByRole('region', { name: 'Work handoffs', exact: true })
      .getByTitle('Open source meeting'),
  ).toHaveAttribute('href', `/sessions/${id}`);

  await page.goto(`${corral.server.url}/sessions/${id}`);
  await expect(meetingStage(page)).toHaveAttribute('data-meeting-stage', 'beside');
  await openHandoff(page);
  await expect(goal).toHaveValue('Measure before releasing');
  await sheet.getByText('Options', { exact: true }).click();
  await sheet.getByRole('button', { name: 'Hand off as draft', exact: true }).click();
  await expect.poll(async () => (await handoffs()).length).toBe(2);
  expect((await handoffs())[0]).toMatchObject({ state: 'drafted', runId: null });
  expect((await handoffs())[0]?.targetSessionId).not.toBe(targetId);
  // The same words are the same decision: nothing is written twice.
  expect((await meeting(page, id)).decisions).toHaveLength(1);
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);

  const source = join(corral.workspace, 'handoff-source');
  mkdirSync(source);
  writeFileSync(
    join(source, 'setup.cjs'),
    [
      "const fs = require('node:fs');",
      "fs.writeFileSync('waiting', '');",
      "setInterval(() => { if (fs.existsSync('ready')) process.exit(0); }, 50);",
    ].join('\n'),
  );
  commitProject(source);
  const bindingId = await page.evaluate(async (path) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    const configure = async (method: string, body: object) => {
      const response = await fetch('/api/v1/projects/default/workspace', {
        method,
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Could not prepare the test project.');
      return (await response.json()).binding;
    };
    const binding = await configure('PUT', { path });
    await configure('PATCH', {
      setupCommand: 'node setup.cjs',
      setupRevision: binding.setupRevision,
    });
    return binding.bindingId as string;
  }, source);
  await expect(sheet).toBeHidden();
  await openHandoff(page);
  await start.click();
  await expect(sheet).toBeHidden();
  await expect(lane(page, 'work')).toContainText('Preparing the worktree');
  const preparing = (await handoffs()).find((receipt) => receipt.preparingCopy);
  if (!preparing) throw new Error('Missing the accepted handoff.');
  const copy = join(`${corral.workspace}-worktrees`, bindingId, preparing.targetSessionId);
  await expect.poll(() => existsSync(join(copy, 'waiting'))).toBe(true);
  const pending = lane(page, 'work').locator(`[data-handoff="${preparing.commandId}"]`);
  await expect(pending.getByRole('button', { name: 'Cancel handoff' })).toBeEnabled();
  await pending.getByTitle('Open target conversation').click();
  await expect(page.getByRole('region', { name: 'Work handoffs', exact: true })).toContainText(
    'Preparing the worktree',
  );
  await expect(page.getByTestId('decision-brief')).toContainText('Measure before releasing');
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);
  writeFileSync(join(copy, 'ready'), '');
  await page.goto(`${corral.server.url}/sessions/${id}`);
  await expect
    .poll(
      async () => (await handoffs()).find((receipt) => receipt.state === 'started')?.result?.status,
    )
    .toBe('succeeded');
  const started = (await handoffs()).find((receipt) => receipt.state === 'started');
  if (!started) throw new Error('The handoff must start a work session Run.');
  expect(started.runId).toBeTruthy();
  expect((await session(page, started.targetSessionId)).entries).toContainEqual(
    expect.objectContaining({ runId: started.runId, state: 'started' }),
  );
  await expect(
    lane(page, 'work').locator('[data-outcome="state"]').filter({ hasText: 'Request completed' }),
  ).toBeVisible();
  const row = lane(page, 'work').locator(`[data-handoff="${started.commandId}"]`);
  // Whose words went into the work is asked first; the result is also open to everyone.
  await expect(row.getByRole('button', { name: 'Ask Architect again', exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Discuss this result', exact: true }).click();
  await expect.poll(async () => (await meeting(page, id)).rounds.length).toBe(3);
  const discussion = (await meeting(page, id)).rounds[2];
  expect(discussion?.message).toBe('Does this result meet what we agreed on?');
  expect(discussion?.workResult?.diagnostics).toMatchObject({
    runId: started.runId,
    artifactVersionId: started.result?.artifactVersionId,
  });
  await expect(page.locator('[data-meeting-work-result]')).toContainText(
    'Keep one service and preserve the API.',
  );
  const item = started.criteriaItemMap?.[0];
  if (!item) throw new Error('Missing handed-over criterion');
  const count = corral.server.coordinator.listRuns().length;
  await page.goto(`${corral.server.url}/sessions/${started.targetSessionId}`);
  const run = page.getByTestId('run-card-' + started.runId);
  await run.getByTestId('run-result-line').click();
  const criteria = run.getByTestId('run-result-criteria');
  await expect(criteria).toContainText('Existing clients still work');
  const origin = criteria.getByRole('link', { name: /Open the meeting card for criterion 1/ });
  await expect(origin).toHaveAttribute('href', `/sessions/${id}?item=${item.itemId}`);
  await origin.press('Enter');
  // No card of the board holds this line, so its handoff opens at it.
  await expect(lane(page, 'work').locator('li[aria-current="true"]')).toBeFocused();
  await expect(lane(page, 'work').locator('li:focus')).toHaveText('Existing clients still work');
  await page.goBack();
  const brief = page.getByTestId('decision-brief');
  await expect(brief).toContainText('Measure before releasing');
  await expect(brief.getByText('Existing clients still work', { exact: true })).toBeVisible();
  await brief.getByText('Handoff details', { exact: true }).click();
  await expect(brief.getByText('UI redesign', { exact: true })).toBeVisible();
  await expect(brief.getByText('Split services immediately', { exact: true })).toBeVisible();
  expect(corral.server.coordinator.listRuns()).toHaveLength(count);
  expect(corral.errors).toEqual([]);
});

async function checkedProject(page: Page, corral: Harness) {
  const source = join(corral.workspace, 'api');
  mkdirSync(join(source, '.corral'), { recursive: true });
  mkdirSync(join(source, 'notes'));
  // The simulated worker writes its answer through the file broker to notes/main.md.
  writeFileSync(join(source, 'notes/main.md'), 'GET /v1/items\n');
  writeFileSync(
    join(source, 'unit.cjs'),
    `const api = require('node:fs').readFileSync('notes/main.md', 'utf8');
     require('node:assert').ok(api.includes('GET /v1/items'), 'Missing v1 list endpoint');`,
  );
  writeFileSync(
    join(source, 'lint.cjs'),
    "console.error('Existing lint error'); process.exitCode = 1;",
  );
  const checks = ['unit', 'lint'].map((id) => ({
    id,
    name: id,
    argv: ['node', `${id}.cjs`],
    timeoutMs: 5000,
  }));
  writeFileSync(join(source, '.corral/checks.json'), JSON.stringify(checks));
  commitProject(source);

  const api = `${corral.server.url}/api/v1`;
  const { csrfToken } = await (await page.request.get(`${api}/session`)).json();
  const headers = { origin: corral.server.url, 'x-corral-csrf': csrfToken };
  const binding = await page.request.put(`${api}/projects/default/workspace`, {
    headers,
    data: { path: source },
  });
  await expect(binding).toBeOK();
  const config = `${api}/projects/default/shared-config`;
  const { diskHash } = await (await page.request.get(config)).json();
  await expect(
    await page.request.post(`${config}/trust`, { headers, data: { expectedHash: diskHash } }),
  ).toBeOK();
  return { source, bindingId: (await binding.json()).binding.bindingId as string };
}

test.describe('asking the original speaker after automatic checks', () => {
  const criterion = '기존 API를 유지한다';
  const agreement = '동의합니다. 기존 클라이언트도 계속 지원해야 합니다.';
  const goal = 'Update the list endpoint';
  const initial = 'Only GET /v2/items is available.';
  const repaired = 'GET /v1/items is still supported.';
  const confirmed = '기존 API가 유지됐습니다.';
  const prompts = new Map<string, string>();
  test.use({
    agentReply: {
      reply: (_turn, input) => {
        if (input.agent.name === 'Builder') return agreement;
        if (input.agent.name === 'Architect') {
          const brief = input.inputs.map((item) => item.text).join('\n');
          prompts.set(input.runId, brief);
          return brief.includes('Work result for discussion') ? confirmed : criterion;
        }
        const revision = input.inputs.find((item) => item.name === 'Revision request');
        if (!revision) return initial;
        prompts.set(input.runId, revision.text);
        return repaired;
      },
    },
  });

  test('asks only Architect about the repaired result and keeps the original handoff', async ({
    page,
    corral,
  }) => {
    test.setTimeout(60_000);
    await corral.open('/');
    const { source, bindingId } = await checkedProject(page, corral);
    const id = await createMeeting(page, corral);
    const timeline = page.getByTestId('chat-timeline');
    await send(page, '@Architect 목록 API의 완료 기준을 제안해 주세요.');
    await finishReplies(page, id, 0);
    await send(page, '@Builder 이 기준에 동의하나요?');
    await finishReplies(page, id, 1);
    await expect(timeline.getByRole('article', { name: 'Builder' })).toContainText(agreement);
    const proposal = timeline.getByRole('article', { name: 'Architect' });
    await proposal.getByText(criterion, { exact: true }).click({ clickCount: 3 });
    await proposal.getByRole('button', { name: 'Pin passage' }).click();
    const panel = decisionPanel(page);
    await panel.getByText(/^Full minutes/).click();
    await panel.getByRole('listitem').filter({ hasText: criterion }).hover();
    await panel.getByRole('button', { name: `Actions for “${criterion}”` }).click();
    await page.getByRole('menuitem', { name: 'Record in decision' }).press('ArrowRight');
    await page.getByRole('menuitem', { name: 'Set as a completion criterion' }).click();
    await expect(lane(page, 'settled')).toContainText(criterion);

    const sheet = await openHandoff(page);
    await expect(sheet.locator('[data-handoff-lines="criteria"]')).toContainText(criterion);
    await sheet.getByRole('textbox', { name: 'What to do', exact: true }).fill(goal);
    await sheet.getByRole('button', { name: 'Start work', exact: true }).click();
    await expect(sheet).toBeHidden();
    const before = await meeting(page, id);
    const architect = before.config.participants.find((person) => person.name === 'Architect');
    const decisionVersionId = before.decisions?.[0]?.versionId;
    const adopted = before.board?.cardDispositions[0];
    if (!architect || !decisionVersionId || !adopted)
      throw new Error('Missing Architect or the adopted decision.');
    const sourceRefs = [
      { roundId: before.rounds[0]?.roundId, participantId: architect.participantId },
    ];
    const { cardId, itemId } = adopted;
    expect(before.board?.cardDispositions).toMatchObject([
      { disposition: 'adopted', field: 'acceptanceCriteria' },
    ]);
    expect(before.decisions).toMatchObject([
      {
        content: { goal, acceptanceCriteria: [criterion] },
        itemMetadata: [
          { itemId, boardCardId: cardId, field: 'acceptanceCriteria', index: 0, sourceRefs },
        ],
      },
    ]);

    const row = lane(page, 'work').locator('[data-handoff]');
    await expect(row.getByText('Request completed', { exact: true })).toBeVisible({
      timeout: 20_000,
    });
    const receipts = await listHandoffs(page, id);
    expect(receipts).toHaveLength(1);
    const [receipt] = receipts;
    if (!receipt?.requestId) throw new Error('The handoff did not start a work request.');
    const { targetSessionId, requestId } = receipt;
    const { coordinator } = corral.server;
    const work = coordinator.getWorkRequest(requestId);
    if (!work) throw new Error('Missing work request.');
    const [runA, runB] = work.runIds;
    if (!runA || !runB) throw new Error('Expected one work run and one repair.');
    const artifactA = coordinator.getSnapshot(runA).projection.output?.artifactVersionIds[0];
    const artifactB = coordinator.getSnapshot(runB).projection.output?.artifactVersionIds[0];
    if (!artifactA || !artifactB) throw new Error('Both runs must have a result.');
    expect(artifactB).not.toBe(artifactA);
    expect(coordinator.getArtifactText(runA, artifactA)).toBe(initial);
    expect(coordinator.getArtifactText(runB, artifactB)).toBe(repaired);
    const origin = {
      sourceSessionId: id,
      decisionVersionId,
      automaticChecks: true,
      criteriaItemMap: [{ position: 1, itemId, cardId, sourceRefs }],
    };
    expect(receipt).toMatchObject({
      ...origin,
      state: 'started',
      criteria: [criterion],
      runId: runA,
      result: {
        runId: runB,
        repairCount: 1,
        artifactVersionId: artifactB,
        phase: 'completed',
        status: 'succeeded',
      },
    });
    expect(coordinator.getRunSnapshot(runA)).toMatchObject({
      requestId,
      input: { brief: receipt.brief, criteria: [criterion] },
      meetingHandoff: { ...origin, targetSessionId, commandId: receipt.commandId },
    });
    expect(receipt.brief).toContain(goal);
    expect(receipt.brief).toContain(criterion);
    expect(work).toMatchObject({
      sessionId: targetSessionId,
      phase: 'completed',
      round: 2,
      maxContinuations: 1,
      failures: [{ runId: runA, condition: 'checks', summary: 'Failed checks: unit' }],
    });
    expect(work.checks?.filter((check) => check.commandId === 'unit')).toMatchObject([
      { runId: runA, verdict: 'fail' },
      { runId: runB, verdict: 'pass' },
    ]);
    expect(work.checks?.filter((check) => check.commandId === 'lint')).toMatchObject([
      { runId: runA, verdict: 'fail', advisory: 'already_failing' },
      { runId: runB, verdict: 'fail', advisory: 'already_failing' },
    ]);
    expect(prompts.get(runB)).toContain('Missing v1 list endpoint');
    expect(prompts.get(runB)).not.toContain('lint');
    const copy = join(`${corral.workspace}-worktrees`, bindingId, targetSessionId);
    expect(readFileSync(join(copy, 'notes/main.md'), 'utf8').trim()).toBe(repaired);
    expect(readFileSync(join(source, 'notes/main.md'), 'utf8')).toBe('GET /v1/items\n');

    const target = await session(page, targetSessionId);
    expect(target.entries).toMatchObject([{ runId: runA, state: 'started' }]);
    expect(coordinator.listRuns({ sessionId: targetSessionId })).toHaveLength(2);
    const runs = coordinator.listRuns().map((run) => run.runId);
    const outcome = ['1 check passed', 'Already failing before the work: lint', '1 automatic fix'];
    await page.reload();
    for (const text of outcome) await expect(row.getByText(text, { exact: true })).toBeVisible();
    expect(await listHandoffs(page, id)).toEqual(receipts);
    expect(coordinator.listRuns().map((run) => run.runId)).toEqual(runs);
    await row.getByRole('button', { name: 'Ask Architect again', exact: true }).click();
    await finishReplies(page, id, before.rounds.length);
    const after = await meeting(page, id);
    expect(after.rounds).toHaveLength(before.rounds.length + 1);
    const asked = after.rounds.at(-1);
    const replyId = asked?.answers[0]?.runId;
    if (!asked || !replyId) throw new Error('Expected a reply to the work result.');
    const question = 'Does this result address the points you raised? What remains open?';
    expect(asked).toMatchObject({
      kind: 'mention',
      message: question,
      participantIds: [architect.participantId],
      answers: [{ participantId: architect.participantId, status: 'answered', text: confirmed }],
      workResult: {
        diagnostics: {
          decisionVersionId,
          targetSessionId,
          runId: runB,
          artifactVersionId: artifactB,
        },
        phase: 'completed',
        round: 2,
        text: repaired,
        points: [criterion],
        checks: expect.arrayContaining([
          expect.objectContaining({ name: 'unit', verdict: 'pass' }),
          expect.objectContaining({ name: 'lint', verdict: 'fail', reason: 'already_failing' }),
        ]),
      },
    });
    expect(asked.workResult?.checks).toHaveLength(2);
    expect(asked.workResult?.adoption).toBe(work.approval?.decision);
    const material = prompts.get(replyId);
    expect(material).toContain(`"points":["${criterion}"]`);
    expect(material).toContain(repaired);
    expect(material).not.toContain(initial);

    const message = timeline.locator(`[data-chat-item="${asked.roundId}:message"]`);
    const card = message.getByRole('region', { name: 'Work result' });
    const excerpt = card.locator('[data-result-excerpt]');
    await expect(excerpt).toBeVisible();
    await expect(excerpt).toHaveText(repaired);
    await expect(card.getByRole('link', { name: goal })).toHaveAttribute(
      'href',
      `/sessions/${targetSessionId}`,
    );
    for (const text of outcome) await expect(card.getByText(text, { exact: true })).toBeVisible();
    await expect(message.getByTestId('round-status')).toHaveText('To: Architect');
    const bubble = message.getByText(question, { exact: true });
    await expect(bubble).toBeVisible();
    await expect(timeline.getByRole('article', { name: 'Architect' }).last()).toContainText(
      confirmed,
    );
    const [bounds, below] = await Promise.all([card.boundingBox(), bubble.boundingBox()]);
    if (!bounds || !below) throw new Error('Missing the result card or question.');
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(below.y);

    expect(after.decisions).toEqual(before.decisions);
    expect(after.decisionWithdrawals).toEqual(before.decisionWithdrawals);
    expect(after.board?.cardDispositions).toEqual(before.board?.cardDispositions);
    expect(await listHandoffs(page, id)).toEqual(receipts);
    expect((await session(page, targetSessionId)).entries).toEqual(target.entries);
    expect(coordinator.getWorkRequest(requestId)).toEqual(work);
    expect(coordinator.listRuns().filter((run) => !runs.includes(run.runId))).toMatchObject([
      { runId: replyId },
    ]);
    expect(corral.errors).toEqual([]);
  });
});

test('unsent meeting drafts survive navigation, reload and closing their tab', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await expect(page).toHaveURL(/\/sessions\/session_/);
  const workUrl = page.url();
  await requestBox(page).fill('Keep the work draft too');
  const id = await createMeeting(page, corral, false);
  const meetingUrl = page.url();
  const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
  await box.fill('Meeting draft with exact punctuation!');
  await chooseRecipients(page, 'Participant 2');
  await page.goto(workUrl);
  await expect(requestBox(page)).toHaveValue('Keep the work draft too');
  await page.goto(meetingUrl);
  await expect(box).toHaveValue('Meeting draft with exact punctuation!');
  await page.reload();
  await expect(box).toHaveValue('Meeting draft with exact punctuation!');
  await expect(recipients(page, 'Participant 2')).toBeVisible();
  const second = await page.context().newPage();
  await second.goto(meetingUrl);
  await second
    .getByRole('textbox', { name: 'Meeting message', exact: true })
    .fill('Saved before closing this tab');
  await second.close();
  await page.reload();
  await expect(box).toHaveValue('Saved before closing this tab');
  // The draft is cleared where each part is: the text in the box, the recipients by Auto.
  await expect(page.getByRole('button', { name: 'Clear draft', exact: true })).toHaveCount(0);
  await box.fill('');
  await chooseRecipients(page, 'Auto');
  await page.reload();
  await expect(box).toHaveValue('');
  await expect(recipients(page, 'Auto')).toBeVisible();
  expect((await meeting(page, id)).rounds).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test.describe('default simulation', () => {
  test.use({ agentReply: { reply: simulatedReply } });
  test('supports minutes and handoff without exposing diagnostic input dumps', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral, false);
    await send(page, 'Try a meeting handoff');
    await finishReplies(page, id, 0);
    await expect(page.getByTestId('chat-timeline')).toContainText('Simulated reply');
    await expect(page.getByTestId('chat-timeline')).not.toContainText('brief@run_input');
    await takeNotes(page);
    await finishReplies(page, id, 1);
    await expect
      .poll(async () => (await meeting(page, id)).minutes?.[0]?.document?.candidates.length)
      .toBe(1);
    // The secretary's line opens its draft, whole, on the narrowest screen.
    await page.setViewportSize({ width: 320, height: 800 });
    const draft = page
      .getByTestId('chat-timeline')
      .getByRole('button', { name: /Draft to hand off: Try the meeting handoff in simulation/ });
    await expect(draft).toBeVisible();
    await waitForStill(page, { stillMs: 200 });
    // At the bottom edge, Jump to latest can appear over the draft between press and release.
    await draft.evaluate((button) => button.scrollIntoView({ block: 'end' }));
    await draft.click();
    const sheet = page.getByRole('dialog', { name: 'Hand off to work', exact: true });
    const goal = sheet.getByRole('textbox', { name: 'What to do', exact: true });
    await expect(goal).toHaveValue('Try the meeting handoff in simulation');
    await expect(goal).toBeInViewport({ ratio: 1 });
    const start = sheet.getByRole('button', { name: 'Start work', exact: true });
    await expect(start).toBeFocused();
    await expect(start).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      320,
    );
    await sheet.getByText('Options', { exact: true }).click();
    await sheet.getByRole('button', { name: 'Hand off as draft', exact: true }).press('Enter');
    await expect
      .poll(async () => {
        const response = await page.request.get(
          `${corral.server.url}/api/v1/sessions/${id}/meeting-handoffs`,
        );
        return (await response.json()).handoffs[0]?.state;
      })
      .toBe('drafted');
    expect((await meeting(page, id)).decisions).toHaveLength(1);
    await page.screenshot({ path: test.info().outputPath('simulation-meeting-handoff.png') });
    expect(corral.errors).toEqual([]);
  });
});

test.describe('secretary failure', () => {
  test.use({ agentReply: { reply: () => 'Invalid structured minutes' } });
  test('shows one visible failure and retries from the conversation', async ({ page, corral }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral, false);
    await send(page, 'Discuss an example');
    await finishReplies(page, id, 0);
    await takeNotes(page);
    await finishReplies(page, id, 1);
    const recovery = page
      .getByRole('alert')
      .filter({ hasText: 'The minutes could not be written.' });
    await expect(recovery).toBeVisible();
    await page.getByRole('button', { name: 'Request minutes again', exact: true }).click();
    await finishReplies(page, id, 2);
    await expect(recovery).toHaveCount(1);
    await expect(recovery).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('meeting-minutes-failure.png') });
    expect(corral.errors).toEqual([]);
  });
});

test.describe('meeting images', () => {
  test.use({ live: true, codexLogin: true, imageInput: true, meetingScores: [0.1, 0.9, 0.1] });

  test('pastes a clipboard image and shows the message before the meeting acknowledges it', async ({
    page,
    context,
    corral,
  }) => {
    await corral.open('/');
    const settings = await openSettings(page);
    await settings.getByRole('switch', { name: 'AI message suggestions' }).click();
    await closeSettings(page);
    const id = await createMeeting(page, corral, false);
    const prediction = 'Which labels in the diagram need a closer look?';
    let sawImage = false;
    corral.fake?.setResponses([
      (input) => {
        sawImage = input.messages.some(
          (message) =>
            Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
        );
        return fauxAssistantMessage('I can see the diagram.');
      },
      fauxAssistantMessage(
        '{"decisionPoints":[],"agreements":[],"remainingDissent":[],"unverifiedFacts":[]}',
      ),
      fauxAssistantMessage(prediction),
    ]);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: corral.server.url,
    });
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 16;
      canvas.getContext('2d')?.fillRect(0, 0, 8, 8);
      const png = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No PNG')))),
      );
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    });
    const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
    const prompt = 'Describe this diagram';
    await box.fill(prompt);
    await box.press('ControlOrMeta+v');
    await expect(page.getByRole('button', { name: 'Remove image pasted-image.png' })).toBeVisible();
    await expect(box).toHaveValue(prompt);
    const sendRound = new Gate();
    await page.route('**/meeting/rounds', async (route) => {
      await sendRound.wait();
      await route.continue();
    });
    await box.press('Enter');
    const timeline = page.getByTestId('chat-timeline');
    try {
      await expect.poll(() => sendRound.waiting).toBe(1);
      await expect(timeline.getByText(prompt, { exact: true })).toBeVisible();
      await expect(timeline).toContainText('pasted-image.png');
      await expect(box).toHaveValue('');
    } finally {
      sendRound.open();
    }
    await finishReplies(page, id, 0);
    expect(sawImage).toBe(true);
    expect((await meeting(page, id)).rounds[0]?.images).toMatchObject([
      { name: 'pasted-image.png', width: 32, height: 16 },
    ]);
    await expect(timeline.getByText(prompt, { exact: true })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Insert suggestion' })).toBeVisible();
    await box.press('Tab');
    await expect(box).toHaveValue(prediction);
    expect((await meeting(page, id)).rounds).toHaveLength(1);
    expect(corral.errors).toEqual([]);
  });
});

test('reads working and committed changes from a meeting without leaving its draft', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const { source } = await checkedProject(page, corral);
  writeFileSync(join(source, 'notes/main.md'), 'GET /v1/items\nGET /v2/items\n');
  await createMeeting(page, corral, false);
  const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
  await box.fill('Compare the two APIs');
  const actions = page
    .getByRole('banner')
    .getByRole('button', { name: 'Actions for Dinner chat', exact: true });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Git history and changes' }).click();
  const git = page.getByRole('dialog', { name: 'Git history and changes' });
  await git.getByRole('button', { name: /notes\/main.md/ }).click();
  await expect(git).toContainText('GET /v2/items');
  await expect(git.getByRole('button', { name: /Stage|Commit|Push|Pull/ })).toHaveCount(0);
  await git.getByRole('tab', { name: 'Commits' }).click();
  await git.getByRole('button', { name: /base/ }).click();
  await git.getByRole('button', { name: /notes\/main.md/ }).click();
  await expect(git).toContainText('GET /v1/items');
  await page.keyboard.press('Escape');
  await expect(git).toBeHidden();
  await expect(actions).toBeFocused();
  await expect(box).toHaveValue('Compare the two APIs');
  expect(corral.errors).toEqual([]);
});

test.describe('meeting judge in a connected workspace', () => {
  test.use({ live: true, codexLogin: true });

  test('creates with a chosen chat model and switches back to local in Participants', async ({
    page,
    corral,
  }) => {
    await corral.open('/settings/models');
    const method = page.getByRole('combobox', { name: 'Meeting judge type', exact: true });
    const setting = page.getByRole('region', { name: 'Meeting judge', exact: true });
    const saveDefault = setting.getByRole('button', { name: 'Save meeting default' });
    await expect(method).toContainText('EmbeddingGemma 2');
    await method.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: 'Dedicated decision model' }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(setting.getByRole('alert')).toContainText('No connected decision model');
    await expect(saveDefault).toBeDisabled();
    await method.click();
    await page.getByRole('option', { name: 'Connected chat model' }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await chooseModel(page, 'Meeting judge model', /Test B/);
    await saveDefault.click();
    await expect(
      setting.getByRole('status').filter({ hasText: 'Saved for new meetings' }),
    ).toBeVisible();
    await expect(
      setting.getByRole('button', { name: /Meeting judge model: Test B/ }),
    ).toBeVisible();
    await page.goto(`${corral.server.url}/projects/default`);
    await page.getByRole('button', { name: 'New meeting', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
    await expect(dialog.getByRole('button', { name: /Meeting judge model: Test B/ })).toBeVisible();
    await dialog.getByRole('button', { name: 'Create meeting', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Meeting message' })).toBeVisible();
    const id = new URL(page.url()).pathname.split('/').at(-1);
    if (!id) throw new Error('Expected a new meeting');
    expect((await meeting(page, id)).config.judge).toMatchObject({
      kind: 'chat',
      profileId: 'model-b',
    });
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    await page.reload();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 760 });
    await page
      .getByRole('banner')
      .getByRole('button', { name: /Actions for/ })
      .click();
    await page.getByRole('menuitem', { name: 'Participants', exact: true }).click();
    await expect(page.getByRole('button', { name: /Meeting judge model: Test B/ })).toBeVisible();
    await method.click();
    await page.getByRole('option', { name: /EmbeddingGemma 2/ }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    const save = page.getByRole('button', { name: 'Save meeting judge' });
    await save.click();
    await expect(save).toBeHidden();
    await expect(method).toContainText('EmbeddingGemma 2');
    expect((await meeting(page, id)).config.judge).toBeUndefined();
    await page.goto(`${corral.server.url}/settings/models`);
    await expect(
      setting.getByRole('button', { name: /Meeting judge model: Test B/ }),
    ).toBeVisible();
    expect(corral.fake?.seen.hostRequests).toHaveLength(0);
    expect(corral.errors).toEqual([]);
  });
});

async function renameMeeting(tab: Page, name: string) {
  await tab
    .getByRole('banner')
    .getByRole('button', { name: /Actions for/ })
    .click();
  await tab.getByRole('menuitem', { name: 'Rename conversation', exact: true }).click();
  const dialog = tab.getByRole('dialog', { name: 'Rename conversation' });
  await dialog.getByRole('textbox').fill(name);
  return dialog;
}

test('renaming a meeting keeps a competing title until the conflict is acknowledged', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const id = await createMeeting(page, corral, false);
  const other = await page.context().newPage();
  await other.goto(page.url());
  const first = await renameMeeting(page, 'Local draft');
  const second = await renameMeeting(other, 'Other title');
  await second.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(second).toBeHidden();
  await first.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(first.getByRole('alert')).toContainText('Other title');
  await expect(first.getByRole('textbox')).toHaveValue('Local draft');
  expect((await session(page, id)).title).toBe('Other title');
  await first.getByRole('button', { name: 'Replace title' }).click();
  await expect(first).toBeHidden();
  expect((await session(page, id)).title).toBe('Local draft');
  expect(corral.errors).toEqual([
    'Failed to load resource: the server responded with a status of 409 (Conflict)',
  ]);
});

test('a meeting deleted after a rename conflict no longer offers to overwrite its title', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const id = await createMeeting(page, corral, false);
  const dialog = await renameMeeting(page, 'Local name');
  const change = (method: 'PATCH' | 'DELETE') =>
    page.evaluate(
      async ({ method, id }) => {
        const { csrfToken } = await (await fetch('/api/v1/session')).json();
        const path = '/api/v1/sessions/' + id;
        const current = await (await fetch(method === 'DELETE' ? path + '/deletion' : path)).json();
        const response = await fetch(path, {
          method,
          headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
          body: JSON.stringify({
            expectedRevision: current.revision,
            ...(method === 'PATCH' ? { title: 'Competing name' } : {}),
          }),
        });
        return response.status;
      },
      { method, id },
    );
  expect(await change('PATCH')).toBe(200);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Competing name');
  expect(await change('DELETE')).toBe(204);
  const replace = dialog.getByRole('button', { name: 'Replace title', exact: true });
  await replace.click();
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
  await expect(replace).toHaveCount(0);
  await expect(dialog.getByRole('textbox')).toHaveValue('Local name');
  await expect(dialog.getByRole('alert')).toHaveText('This conversation is no longer available.');
  expect(corral.errors).toEqual([
    'Failed to load resource: the server responded with a status of 409 (Conflict)',
    'Failed to load resource: the server responded with a status of 404 (Not Found)',
  ]);
});

async function meetingWithSource(page: Page, corral: Harness) {
  await corral.open('/');
  const source = join(corral.workspace, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'main.ts'), 'first\nsecond\nthird\n');
  const linked = await page.evaluate(async (path) => {
    const { csrfToken } = await (await fetch('/api/v1/session')).json();
    return (
      await fetch('/api/v1/projects/default/workspace', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({ path }),
      })
    ).ok;
  }, source);
  expect(linked).toBe(true);
  const id = await createMeeting(page, corral, false);
  await send(page, 'Review the source');
  await finishReplies(page, id, 0);
  // Supply the read trace a simulated answer does not produce. The file and its viewer are real.
  await page.route(`**/api/v1/sessions/${id}/meeting`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const view = await response.json();
    view.rounds[0].answers[0].readFiles = ['main.ts'];
    await route.fulfill({ response, json: view });
  });
  await page.reload();
  await page.getByText('Read 1 file', { exact: true }).click();
  return { id, file: page.getByRole('button', { name: 'main.ts', exact: true }) };
}

test('meeting file actions and close stay independently clickable at each width', async ({
  page,
  corral,
}) => {
  const { file } = await meetingWithSource(page, corral);
  for (const width of [1280, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await file.click();
    const dialog = page.getByRole('dialog', { name: 'main.ts' });
    const more = dialog.getByRole('button', { name: 'More actions for main.ts' });
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(more).toBeVisible();
    const actions = await more.boundingBox();
    const dismiss = await close.boundingBox();
    if (!actions || !dismiss) throw new Error('Missing file actions');
    expect(actions.x + actions.width).toBeLessThanOrEqual(dismiss.x);
    await more.click();
    await expect(page.getByRole('menuitem', { name: 'Reference lines…' })).toBeVisible();
    await page.keyboard.press('Escape');
    await close.click();
    await expect(dialog).toBeHidden();
  }
  expect(corral.errors).toEqual([]);
});

test('meeting file references insert at the caret, survive reload and preserve recipients', async ({
  page,
  corral,
}) => {
  const { id, file } = await meetingWithSource(page, corral);
  const field = page.getByRole('textbox', { name: 'Meeting message', exact: true });
  await field.fill('First Last');
  await field.press('Home');
  for (let i = 0; i < 6; i++) await field.press('ArrowRight');
  await file.click();
  const more = page.getByRole('button', { name: 'More actions for main.ts' });
  await more.focus();
  await more.press('Enter');
  await page.getByRole('menuitem', { name: 'Reference lines…' }).click();
  const popover = page.getByRole('dialog', { name: 'Reference lines', exact: true });
  await popover.getByRole('spinbutton', { name: 'To line' }).fill('3');
  await popover.getByRole('button', { name: 'Reference lines', exact: true }).click();
  const value = 'First @main.ts:L1-L3 Last';
  await expect(field).toHaveValue(value);
  await expect(popover).toHaveCount(0);
  await expect(field).toBeFocused();
  await page.keyboard.press('x');
  await expect(field).toHaveValue('First @main.ts:L1-L3 xLast');
  await field.press('Backspace');
  const references = () =>
    page.evaluate(
      (id) => JSON.parse(localStorage.getItem('corral:session-draft:' + id) ?? '{}').references,
      id,
    );
  await expect
    .poll(references)
    .toMatchObject([{ reference: { kind: 'file', path: 'main.ts', lines: { start: 1, end: 3 } } }]);
  await page.reload();
  await expect(field).toHaveValue(value);
  await field.fill('No reference here');
  await expect.poll(references).toEqual([]);
  await send(page, value + ' @Participant 2');
  await finishReplies(page, id, 1);
  const view = await meeting(page, id);
  expect(view.rounds[1]?.participantIds).toEqual([view.config.participants[1]?.participantId]);
  expect(corral.errors).toEqual([]);
});

// docs/specs/features/meeting-bots.md "답변의 구절로 여는 회의"
test('a passage of a reply opens a meeting, and its sent quote leads back to the passage', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  await newConversation(page);
  await requestBox(page).fill('Should we split the service?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const reply = page.locator('[data-reply-body]').filter({ hasText: 'preserve the API' });
  await expect(reply).toBeVisible({ timeout: 20_000 });
  const source = new URL(page.url()).pathname;
  await reply.locator('p').first().click({ clickCount: 3 });
  const toolbar = page.getByTestId('reply-selection');
  await toolbar.getByRole('button', { name: 'Discuss in a meeting', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: 'Create a meeting' });
  await expect(dialog.getByLabel('Meeting name', { exact: true })).toHaveValue(
    'Keep one service and preserve the API.',
  );
  await dialog.getByRole('button', { name: 'Create meeting', exact: true }).click();
  const box = page.getByRole('textbox', { name: 'Meeting message', exact: true });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
  expect((await meeting(page, id)).rounds).toEqual([]);

  await send(page, 'What does this miss?');
  const chip = page.getByRole('button', { name: /^Go to the quoted passage/ });
  await expect(chip).toBeVisible();
  await finishReplies(page, id, 0);
  await chip.click();
  await expect(page).toHaveURL((url) => url.pathname === source);
  await expect(reply).toBeFocused();
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(
    'Keep one service and preserve the API.',
  );
  await expect(requestBox(page)).toHaveValue('');
  expect(corral.errors).toEqual([]);
});
