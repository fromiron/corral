import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, expect, it } from 'vitest';
import { useCancelConfirmation } from '../src/run/cancel-confirmation.ts';

beforeEach(() => sessionStorage.clear());

it('restores a pending stop only for that request and clears it at termination', () => {
  const key = 'corral:cancel-confirmation:run_a';
  sessionStorage.setItem(key, 'pending');
  const { result, rerender } = renderHook(({ ended }) => useCancelConfirmation('run_a', ended), {
    wrapper: StrictMode,
    initialProps: { ended: false },
  });
  expect(result.current[0]).toBe(true);
  rerender({ ended: true });
  expect(result.current[0]).toBe(false);
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('drops a confirmation when switching work or leaving the conversation', async () => {
  const { result, rerender, unmount } = renderHook((id) => useCancelConfirmation(id), {
    initialProps: 'run_a',
    wrapper: StrictMode,
  });
  act(() => result.current[1](true));
  expect(result.current[0]).toBe(true);
  rerender('run_b');
  expect(result.current[0]).toBe(false);
  rerender('run_a');
  expect(result.current[0]).toBe(false);
  act(() => result.current[1](true));
  unmount();
  await Promise.resolve();
  expect(sessionStorage.getItem('corral:cancel-confirmation:run_a')).toBeNull();
});
