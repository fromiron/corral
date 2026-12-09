// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Read } from './reading.ts';
import { useWorkspaceReading } from './workspaceReading.ts';

const services = vi.hoisted(() => ({}));
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const roots: (() => void)[] = [];
afterEach(() => {
  for (const unmount of roots.splice(0)) act(() => unmount());
});

function mount(subject: string[], load: () => Promise<string>) {
  const result: { current: Read<string> | null } = { current: null };
  function Probe() {
    result.current = useWorkspaceReading(subject, 0, load);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  let mounted = true;
  const unmount = () => {
    if (mounted) root.unmount();
    mounted = false;
  };
  roots.push(unmount);
  act(() => root.render(<Probe />));
  return { result, unmount: () => act(unmount) };
}

it('a reading mounted again starts from what the same subject last read, while it reads again', async () => {
  const subject = ['result-bundle', 'session_a', 'run_a'];
  const first = mount(subject, () => Promise.resolve('one criterion'));
  await act(async () => {});
  expect(first.result.current).toEqual({ state: 'ready', value: 'one criterion' });
  first.unmount();

  const again = mount(subject, () => new Promise<string>(() => {}));
  expect(again.result.current).toEqual({ state: 'loading', value: 'one criterion' });

  const other = mount(['result-bundle', 'session_a', 'run_b'], () => new Promise(() => {}));
  expect(other.result.current).toEqual({ state: 'loading' });
});
