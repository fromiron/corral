import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import { Gate, simulatedReply } from '@corral/testkit';
import type { Page } from '@playwright/test';
import { chooseModel, newConversation, requestBox } from '../workbench.ts';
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

const viewSwitch = (page: Page, name: 'Conversation' | 'Whiteboard') =>
  page.locator('[data-meeting-views]').getByRole('button', { name, exact: true });
const whiteboard = (page: Page) => page.locator('[data-meeting-whiteboard]');

async function adoptDecision(page: Page, id: string) {
  await send(page, 'Should we split the service?');
  await finishReplies(page, id, 0);
  await page.getByRole('button', { name: 'Ask secretary to summarize', exact: true }).click();
  await finishReplies(page, id, 1);
  await expect
    .poll(async () => (await meeting(page, id)).minutes?.[0]?.document?.candidates.length)
    .toBe(1);
  await viewSwitch(page, 'Whiteboard').click();
  await expect(page.getByRole('button', { name: 'Hand off to work', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review and adopt', exact: true }).click();
  await page.locator('textarea[name="goal"]').fill('Measure before releasing');
  await page.locator('textarea[name="actions"]').fill('Measure latency');
  await page.getByRole('button', { name: 'Adopt decision', exact: true }).click();
  await expect.poll(async () => (await meeting(page, id)).decisions?.length).toBe(1);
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
  // The recipients are a row of chips above the card; the keyboard alone presses the secretary's.
  await expect(page.getByRole('group', { name: 'Recipients: Auto', exact: true })).toBeVisible();
  const secretary = page
    .getByRole('group', { name: /^Recipients: / })
    .getByRole('button', { name: 'Secretary', exact: true });
  await secretary.focus();
  await page.keyboard.press('Space');
  await expect(secretary).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('group', { name: 'Recipients: Secretary', exact: true }),
  ).toBeVisible();
  // A chip pressed by the keyboard keeps the focus.
  await expect(secretary).toBeFocused();
  await send(page, 'Record the remaining disagreement');
  await finishReplies(page, id, 2);
  await expect(conversation.getByRole('article').last()).toHaveAttribute('aria-label', 'Secretary');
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
    // The whiteboard stays closed until asked for.
    const records = whiteboard(page);
    await expect(records).toHaveCount(0);
    // The composer's blind toggle is the one control named for a round.
    await expect(page.getByRole('button', { name: /rebuttal|(?<!blind )round/i })).toHaveCount(0);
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
    await expect(records).toHaveCount(0);
    await expect(conversation.getByRole('article', { name: 'Secretary', exact: true })).toHaveCount(
      0,
    );
    expect(corral.server.coordinator.listRuns()).toHaveLength(5);

    await page.getByRole('button', { name: 'Ask secretary to summarize', exact: true }).click();
    await finishReplies(page, id, 3);
    await expect(
      conversation.getByRole('article', { name: 'Secretary', exact: true }),
    ).toBeVisible();
    // Where the secretary posts the minutes, they open for review in the whiteboard.
    await conversation
      .getByRole('article', { name: 'Secretary', exact: true })
      .getByRole('button', { name: 'Review in the whiteboard', exact: true })
      .click();
    await expect(records).toBeVisible();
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
    await page.getByRole('button', { name: 'Team answer', exact: true }).click();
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
    await expect(activity.getByText('Cross-review', { exact: true })).toBeVisible();
    await expect(activity).toContainText('Simulation B');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Stop answering', exact: true })).toHaveCount(1);
    await activity.getByRole('button', { name: 'View Independent analysis' }).press('Enter');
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
      await page.getByRole('button', { name: 'Team answer', exact: true }).click();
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
    await page.getByRole('button', { name: 'Team answer', exact: true }).click();
    await send(page, 'Assess the venue');
    await expect
      .poll(async () => (await meeting(page, id)).rounds[2]?.answers[0]?.status)
      .toBe('running');
    const activity = page.getByTestId('activity-bar');
    await expect(activity.getByRole('button', { name: 'Read cross-review' })).toBeVisible();
    await activity.getByRole('button', { name: 'Activity details' }).click();
    await activity.getByRole('button', { name: 'View Independent analysis' }).press('Enter');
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
    await activity.getByRole('button', { name: 'Activity details', exact: true }).click();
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

test('minutes retain dissent and only a human adopts or withdraws a decision', async ({
  page,
  corral,
}) => {
  await corral.open('/');
  const id = await createMeeting(page, corral);
  await adoptDecision(page, id);
  const state = await meeting(page, id);
  expect(state.minutes?.[0]?.document?.remainingDissent[0]?.text).toBe(
    'Measure latency before release.',
  );
  expect(state.decisions?.[0]?.content).toMatchObject({
    goal: 'Measure before releasing',
    actions: ['Measure latency'],
    remainingDissent: ['Builder requires latency measurements before release.'],
  });
  // The adopted decision keeps the dissent in its content, and the board still holds the
  // secretary's dissent card open under what is left to decide.
  await expect(
    page
      .locator('[data-decision-gate="decision"] [data-gate-content]')
      .getByText('Builder requires latency measurements before release.', { exact: true }),
  ).toHaveCount(1);
  await expect(
    page
      .locator('[data-board-lane="decide"]')
      .getByText('Measure latency before release.', { exact: true }),
  ).toBeVisible();
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The whiteboard is a view of the page at every width, never a drawer over it.
  await expect(whiteboard(page)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Revising and withdrawing sit in the menu beside the gate's one main action.
  await page.locator('[data-decision-gate] [data-gate-menu]').click();
  await page.getByRole('menuitem', { name: 'Withdraw decision', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Reason for withdrawal', exact: true })
    .fill('Need another measurement first');
  await page.getByRole('button', { name: 'Record withdrawal', exact: true }).click();
  await expect
    .poll(async () => (await meeting(page, id)).decisionWithdrawals?.[0]?.reason)
    .toBe('Need another measurement first');
  await page.reload();
  await expect(whiteboard(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hand off to work', exact: true })).toHaveCount(0);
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
  const targetTitle = (await session(page, targetId)).title;
  const id = await createMeeting(page, corral);
  await adoptDecision(page, id);
  const handoffs = async (): Promise<MeetingHandoffReceipt[]> => {
    const response = await page.request.get(
      new URL(`/api/v1/sessions/${id}/meeting-handoffs`, page.url()).href,
    );
    expect(response.ok()).toBeTruthy();
    return (await response.json()).handoffs;
  };
  await page.getByRole('button', { name: 'Hand off to work', exact: true }).click();
  await page.getByRole('combobox', { name: 'Target conversation', exact: true }).click();
  // The target is the only untitled conversation here, so its option is its bare title; the
  // value pins it to the target session, apart from "Create new conversation" above it.
  await page
    .getByRole('option', { name: targetTitle, exact: true })
    .and(page.locator(`[data-value="${targetId}"]`))
    .click();
  await page.getByRole('button', { name: 'Hand off and start', exact: true }).click();
  await expect.poll(async () => (await handoffs())[0]?.state).toBe('drafted');
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);
  await page.goto(`${corral.server.url}/sessions/${targetId}`);
  await expect(requestBox(page)).toHaveValue('Keep my unsent request');
  await expect(
    page
      .getByRole('region', { name: 'Work handoffs', exact: true })
      .getByTitle('Open source meeting'),
  ).toHaveAttribute('href', `/sessions/${id}`);

  await page.goto(`${corral.server.url}/sessions/${id}`);
  // The whiteboard was left open here, so it comes back open.
  await expect(viewSwitch(page, 'Whiteboard')).toHaveAttribute('aria-pressed', 'true');
  await expect(whiteboard(page)).toBeVisible();
  await page.getByRole('button', { name: 'Hand off to work', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'New conversation name', exact: true })
    .fill('Saved handoff');
  await page.getByRole('button', { name: 'Hand off as draft', exact: true }).click();
  await expect.poll(async () => (await handoffs()).length).toBe(2);
  expect((await handoffs())[0]).toMatchObject({ state: 'drafted', runId: null });
  expect((await handoffs())[0]?.targetSessionId).not.toBe(targetId);
  expect(corral.server.coordinator.listRuns()).toHaveLength(3);

  await page
    .getByRole('textbox', { name: 'New conversation name', exact: true })
    .fill('Started handoff');
  await page.getByRole('button', { name: 'Hand off and start', exact: true }).click();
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
    page.locator('[data-outcome="state"]').filter({ hasText: 'Request completed' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Discuss this result', exact: true }).click();
  await expect.poll(async () => (await meeting(page, id)).rounds.length).toBe(3);
  const discussion = (await meeting(page, id)).rounds[2]?.message;
  expect(discussion).toContain(`Run: ${started.runId}`);
  expect(discussion).toContain(`Artifact: ${started.result?.artifactVersionId}`);
  expect(discussion).toContain('Keep one service and preserve the API.');
  const item = started.criteriaItemMap?.[0];
  if (!item) throw new Error('Missing adopted criterion');
  const count = corral.server.coordinator.listRuns().length;
  await page.goto(`${corral.server.url}/sessions/${started.targetSessionId}`);
  const run = page.getByTestId('run-card-' + started.runId);
  await run.getByTestId('run-result-line').click();
  const row = run.getByTestId('run-result-criteria');
  await expect(row).toContainText('Existing clients still work');
  const origin = row.getByRole('link', { name: /Open the meeting card for criterion 1/ });
  await expect(origin).toHaveAttribute('href', `/sessions/${id}?item=${item.itemId}`);
  await origin.press('Enter');
  await expect(whiteboard(page)).toBeVisible();
  await expect(whiteboard(page)).toContainText('Existing clients still work');
  await expect(
    whiteboard(page).getByText('Existing clients still work', { exact: true }).first(),
  ).toBeFocused();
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
  await page
    .getByRole('group', { name: 'Recipients: Auto', exact: true })
    .getByRole('button', { name: 'Participant 2', exact: true })
    .click();
  await page.goto(workUrl);
  await expect(requestBox(page)).toHaveValue('Keep the work draft too');
  await page.goto(meetingUrl);
  await expect(box).toHaveValue('Meeting draft with exact punctuation!');
  await page.reload();
  await expect(box).toHaveValue('Meeting draft with exact punctuation!');
  await expect(
    page.getByRole('group', { name: 'Recipients: Participant 2', exact: true }),
  ).toBeVisible();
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
  await page
    .getByRole('group', { name: 'Recipients: Participant 2', exact: true })
    .getByRole('button', { name: 'Auto', exact: true })
    .click();
  await page.reload();
  await expect(box).toHaveValue('');
  await expect(page.getByRole('group', { name: 'Recipients: Auto', exact: true })).toBeVisible();
  expect((await meeting(page, id)).rounds).toHaveLength(0);
  expect(corral.errors).toEqual([]);
});

test.describe('default simulation', () => {
  test.use({ agentReply: { reply: simulatedReply } });
  test('supports minutes, adoption and handoff without exposing diagnostic input dumps', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral, false);
    await send(page, 'Try a meeting handoff');
    await finishReplies(page, id, 0);
    await expect(page.getByTestId('chat-timeline')).toContainText('Simulated response');
    await expect(page.getByTestId('chat-timeline')).not.toContainText('brief@run_input');
    await page.getByRole('button', { name: 'Ask secretary to summarize', exact: true }).click();
    await finishReplies(page, id, 1);
    await expect
      .poll(async () => (await meeting(page, id)).minutes?.[0]?.document?.candidates.length)
      .toBe(1);
    const desktop = page.viewportSize() ?? { width: 1280, height: 800 };
    await page.setViewportSize({ width: 320, height: 800 });
    await page
      .getByRole('button', { name: 'Review in the whiteboard', exact: true })
      .first()
      .click();
    await page.getByRole('button', { name: 'Review and adopt', exact: true }).click();
    await page.getByRole('button', { name: 'Adopt decision', exact: true }).press('Enter');
    await expect.poll(async () => (await meeting(page, id)).decisions?.length).toBe(1);
    const heading = whiteboard(page).getByRole('heading', {
      name: 'Try the meeting handoff in simulation',
      exact: true,
    });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(whiteboard(page).getByText('Decision v1', { exact: true })).toBeInViewport({
      ratio: 1,
    });
    await page.setViewportSize(desktop);
    await page.getByRole('button', { name: 'Hand off to work', exact: true }).click();
    await page
      .getByRole('textbox', { name: 'New conversation name', exact: true })
      .fill('Simulation handoff');
    await page.getByRole('button', { name: 'Hand off as draft', exact: true }).click();
    await expect
      .poll(async () => {
        const response = await page.request.get(
          `${corral.server.url}/api/v1/sessions/${id}/meeting-handoffs`,
        );
        return (await response.json()).handoffs[0]?.state;
      })
      .toBe('drafted');
    await page.screenshot({ path: test.info().outputPath('simulation-meeting-handoff.png') });
    expect(corral.errors).toEqual([]);
  });
});

test.describe('secretary failure', () => {
  test.use({ agentReply: { reply: () => 'Invalid structured minutes' } });
  test('shows one visible failure and retries while the whiteboard stays closed', async ({
    page,
    corral,
  }) => {
    await corral.open('/');
    const id = await createMeeting(page, corral, false);
    await send(page, 'Discuss an example');
    await finishReplies(page, id, 0);
    await page.getByRole('button', { name: 'Ask secretary to summarize', exact: true }).click();
    await finishReplies(page, id, 1);
    const recovery = page
      .getByRole('alert')
      .filter({ hasText: 'The secretary could not prepare the minutes.' });
    await expect(recovery).toBeVisible();
    // The failure shows in the conversation; the whiteboard stays closed.
    await expect(whiteboard(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Request minutes again', exact: true }).click();
    await finishReplies(page, id, 2);
    await expect(recovery).toHaveCount(1);
    await expect(recovery).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('meeting-minutes-failure.png') });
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
        const current = await (await fetch(path)).json();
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
