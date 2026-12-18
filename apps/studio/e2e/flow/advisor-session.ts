import { fauxAssistantMessage } from '@corral/server/testing';
import type { Page } from '@playwright/test';
import { expect, type Harness } from '../server/harness.ts';
import {
  activityBar,
  activityLine,
  newConversation,
  requestBox,
  sendPlaceStop,
  stopConfirmation,
} from '../workbench.ts';

export async function sessionAdvisor(page: Page, sessionId: string, modelProfile: string) {
  await page.evaluate(
    async ({ id, modelProfile }) => {
      const { csrfToken } = await (await fetch('/api/v1/session')).json();
      const session = await (await fetch(`/api/v1/sessions/${id}`)).json();
      const response = await fetch(`/api/v1/sessions/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-corral-csrf': csrfToken },
        body: JSON.stringify({
          advisor: { modelProfile },
          expectedRevision: session.session?.revision ?? session.revision,
        }),
      });
      if (!response.ok) throw new Error(`advisor ${response.status}`);
    },
    { id: sessionId, modelProfile },
  );
}

export async function holdFinalReview(
  page: Page,
  corral: Harness,
  question: string,
  answer: string,
) {
  const review = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  corral.fake?.setResponses([
    fauxAssistantMessage(answer),
    async () => {
      started.resolve();
      await review.promise;
      return fauxAssistantMessage('Nothing to add.');
    },
  ]);
  await corral.open('/projects/default');
  await newConversation(page);
  const sessionId = new URL(page.url()).pathname.split('/').at(-1) as string;
  await sessionAdvisor(page, sessionId, 'model-b');
  const box = requestBox(page);
  await box.fill(question);
  await box.press('Enter');
  await started.promise;
  await expect(activityBar(page)).toHaveAttribute('data-line', 'advisor', { timeout: 30_000 });
  await expect(activityLine(page)).toContainText('Advisor: final review');
  const run = corral.server.coordinator.listRuns()[0];
  if (!run) throw new Error('Missing reviewed run');
  return {
    sessionId,
    runId: run.runId,
    stop: async () => {
      try {
        await sendPlaceStop(page).click();
        await expect(stopConfirmation(page)).toHaveCount(0);
        await expect
          .poll(() => corral.server.coordinator.getSnapshot(run.runId).projection.status)
          .toMatch(/^(cancelling|cancelled)$/);
      } finally {
        review.resolve();
      }
    },
  };
}
