import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import {
  createCorralToastManager,
  type ToastMessage,
  ToastProvider,
  ToastViewport,
  useToast,
} from '../src/components/ui/toast.tsx';

const labels = { region: '앱 내 알림', close: '알림 닫기' };
const actionName = '실행이 완료되었습니다 새 프로젝트 대화 열기';

function message(overrides: Partial<ToastMessage> = {}): ToastMessage {
  return {
    id: 'run-1',
    type: 'success',
    title: '실행이 완료되었습니다',
    description: '새 프로젝트',
    actionLabel: '대화 열기',
    onAction: vi.fn(),
    ...overrides,
  };
}

function mount() {
  const delivery = createCorralToastManager();
  render(
    <ToastProvider manager={delivery.manager}>
      <input aria-label="입력" />
      <ToastViewport labels={labels} />
    </ToastProvider>,
  );
  return delivery;
}

afterEach(() => {
  vi.useRealTimers();
});

it.each(['success', 'error', 'attention'] as const)(
  'announces a %s toast once in the existing localized non-modal region',
  (type) => {
    const { add } = mount();
    const region = screen.getByRole('region', { name: labels.region });
    const input = screen.getByRole('textbox');
    input.focus();
    const toast = message({ type });
    act(() => {
      expect(add(toast)).toBe(toast.id);
    });
    expect(input).toHaveFocus();
    expect(document.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    const group = within(region).getByRole('group', { name: toast.title });
    expect(group).not.toHaveAttribute('aria-modal');
    expect(group).toHaveAttribute('data-type', type);
    expect(group).toHaveAccessibleDescription(toast.description);
    expect(within(group).getByText(toast.title)).toBeVisible();
    expect(within(group).getByRole('button', { name: actionName })).toBeVisible();
    expect(within(group).getByRole('button', { name: labels.close })).toBeVisible();
    expect(group.querySelector('button button')).toBeNull();
  },
);

it('leaves F6 and Shift+F6 to the workspace even while a toast is visible', () => {
  const { add } = mount();
  const input = screen.getByRole('textbox');
  input.focus();
  act(() => {
    add(message());
  });
  for (const shiftKey of [false, true]) {
    if (shiftKey) fireEvent.mouseEnter(screen.getByRole('group'));
    expect(fireEvent.keyDown(input, { key: 'F6', shiftKey })).toBe(true);
    expect(input).toHaveFocus();
  }
});

it('lets workspace navigation receive F6 from a focused toast action', () => {
  const { add } = mount();
  const toast = message();
  act(() => {
    add(toast);
  });
  const action = screen.getByRole('button', { name: actionName });
  act(() => action.focus());
  const keys: boolean[] = [];
  const navigate = (event: KeyboardEvent) => {
    if (event.key === 'F6' && !event.defaultPrevented) keys.push(event.shiftKey);
  };
  document.addEventListener('keydown', navigate);
  try {
    for (const shiftKey of [false, true]) fireEvent.keyDown(action, { key: 'F6', shiftKey });
    expect(keys).toEqual([false, true]);
  } finally {
    document.removeEventListener('keydown', navigate);
  }
});

it('dismisses immediately when the keyboard activates the message, even for a pending action', async () => {
  const user = userEvent.setup();
  const { add } = mount();
  const toast = message({ onAction: vi.fn(() => new Promise<void>(() => {})) });
  act(() => {
    add(toast);
  });
  await user.tab();
  await user.tab();
  expect(screen.getByRole('button', { name: actionName })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(toast.onAction).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
});

it.each(['close', 'Escape'])('dismisses with %s without activating the message', async (method) => {
  const user = userEvent.setup();
  const { add } = mount();
  const toast = message();
  act(() => {
    add(toast);
  });
  const close = screen.getByRole('button', { name: labels.close });
  if (method === 'close') await user.click(close);
  else {
    act(() => close.focus());
    await user.keyboard('{Escape}');
  }
  await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
  expect(toast.onAction).not.toHaveBeenCalled();
});

it('keeps the newest three visible and exposes the overflow when one closes', async () => {
  const { add, close } = mount();
  act(() => {
    for (const id of ['one', 'two', 'three', 'four']) add(message({ id, title: id }));
  });
  expect(screen.getAllByRole('group')).toHaveLength(3);
  expect(screen.getByText('one')).not.toBeVisible();
  expect(screen.getByText('one').closest('[data-limited]')).toHaveAttribute('inert');
  act(() => close('four'));
  await waitFor(() => expect(screen.queryByText('four')).toBeNull());
  expect(screen.getByText('one')).toBeVisible();
});

it.each(['idle', 'hover', 'focus'])('counts down six active seconds on %s', async (mode) => {
  vi.useFakeTimers();
  const advance = (ms: number) => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };
  const { add } = mount();
  const toast = message();
  act(() => {
    add(toast);
  });
  const action = screen.getByRole('button', { name: actionName });
  advance(2000);
  if (mode !== 'idle') {
    if (mode === 'hover') fireEvent.mouseEnter(action);
    else {
      act(() => action.focus());
      act(() => screen.getByRole('button', { name: labels.close }).focus());
    }
    advance(7000);
    expect(action).toBeVisible();
    if (mode === 'hover') fireEvent.mouseLeave(action);
    else act(() => screen.getByRole('textbox').focus());
  }
  advance(3999);
  expect(action).toBeVisible();
  advance(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(32);
  });
  expect(action).not.toBeInTheDocument();
  expect(toast.onAction).not.toHaveBeenCalled();
});

it('keeps an empty live region in the body portal without occupying space or intercepting input', async () => {
  const { add, close } = mount();
  const region = screen.getByRole('region', { name: labels.region });
  expect(region.closest('[data-base-ui-portal]')?.parentElement).toBe(document.body);
  const empty = { width: '0px', height: '0px', pointerEvents: 'none' };
  expect(region).toHaveStyle(empty);
  act(() => {
    add(message());
  });
  expect(region).not.toHaveStyle(empty);
  act(() => close('run-1'));
  await waitFor(() => expect(region).toBeEmptyDOMElement());
  expect(region).toHaveStyle(empty);
});

it('adds, updates and closes a message through the provider-local hook', async () => {
  const { result } = renderHook(useToast, {
    wrapper: ({ children }) => (
      <ToastProvider>
        {children}
        <ToastViewport labels={labels} />
      </ToastProvider>
    ),
  });
  const toast = message();
  act(() => {
    expect(result.current.add(toast)).toBe(toast.id);
  });
  expect(screen.getByText('새 프로젝트')).toBeVisible();
  const { description, ...withoutDescription } = toast;
  act(() => {
    result.current.add({ ...withoutDescription, title: '확인이 필요합니다' });
  });
  expect(screen.getByRole('group', { name: '확인이 필요합니다' })).toBeVisible();
  expect(screen.queryByText('새 프로젝트')).toBeNull();
  expect(screen.getByRole('button', { name: '확인이 필요합니다 대화 열기' })).toBeVisible();
  act(() => result.current.close(toast.id));
  await waitFor(() => expect(screen.queryByRole('group')).toBeNull());
});
