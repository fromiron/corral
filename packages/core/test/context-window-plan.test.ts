import { expect, it } from 'vitest';
import { planContextWindow } from '../src/context-window-plan.ts';

it('reserves output and accounts for fixed declarations, ledger, repository and available history', () => {
  const model = {
    profile: 'small',
    auth: 'api_key' as const,
    provider: 'fixture',
    modelId: 'fixture',
    contextWindow: 16_000,
  };
  const plan = planContextWindow(model, { fixed: 1600, ledger: 300, repository: 800 });
  expect(plan).toMatchObject({
    hardLimit: 8000,
    requestHeadroom: 8000,
    fixed: 1600,
    ledger: 300,
    repository: 800,
    history: 5300,
    historyHigh: 4100,
    historyLow: 1700,
    fits: true,
  });
  expect(plan.fixed + plan.ledger + plan.repository + plan.history + plan.requestHeadroom).toBe(
    model.contextWindow,
  );
  expect(planContextWindow(model, { fixed: 5000, ledger: 400, repository: 3000 })).toMatchObject({
    history: 0,
    fits: false,
  });
});
