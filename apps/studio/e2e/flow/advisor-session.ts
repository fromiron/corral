import type { Page } from '@playwright/test';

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
