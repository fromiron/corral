// @vitest-environment jsdom
import { FakeClock } from '@corral/testkit';
import { act } from 'react';
import { expect, it } from 'vitest';
import { click, render, textOf } from '../pages/changes/brief/brief.fixture.tsx';
import { DemoBrief } from './DemoBrief.tsx';

it('does not open the finished example while the conversation example is starting', async () => {
  const { container } = await render(<DemoBrief disabled />);
  await click(container.querySelector('button'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it('a cancelled recheck cannot replace the evidence in a reopened example', async () => {
  const clock = new FakeClock();
  const { container } = await render(
    <DemoBrief disabled={false} after={clock.after.bind(clock)} />,
  );
  const open = () => click(container.querySelector('button'));
  const action = (name: string) =>
    click(
      [...document.querySelectorAll('[role="dialog"] button')].find(
        (button) => textOf(button) === name,
      ),
    );
  const log = () => textOf(document.querySelector('[aria-label="Check log"]'));
  await open();
  await action('Change the example file');
  await action('Check again');
  await click(document.querySelector('[aria-label="Close"]'));
  await open();
  await action('Change the example file');
  await act(async () => clock.advance(2_000));
  expect(log()).toContain('Simulated · v1');
  expect(textOf(document.querySelector('[role="status"]'))).toContain('Checked an earlier version');
  await action('Check again');
  await act(async () => clock.advance(2_000));
  expect(log()).toContain('Simulated · v2');
});
