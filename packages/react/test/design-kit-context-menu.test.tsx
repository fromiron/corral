import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import {
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from '../src/components/ui/menu.tsx';

// A row opens its actions two ways: its ⋯ button and a right-click anywhere on it. Both lists
// hold the same items, only one is open at a time, and a text field inside the row keeps the
// system's own menu.

function Row({ onRename = () => {}, onArchive = () => {}, disabled = false }) {
  const items = (
    <>
      <MenuItem onClick={onRename}>이름 변경</MenuItem>
      <MenuItem onClick={onArchive}>보관</MenuItem>
    </>
  );
  return (
    <ContextMenu disabled={disabled}>
      <ContextMenuTrigger render={<li data-testid="row" />}>
        <span>회의록 정리</span>
        <input aria-label="메모" />
        <Menu>
          <MenuTrigger aria-label="회의록 정리 작업">⋯</MenuTrigger>
          <MenuPopup>{items}</MenuPopup>
        </Menu>
      </ContextMenuTrigger>
      <ContextMenuPopup>{items}</ContextMenuPopup>
    </ContextMenu>
  );
}

function rightClick(target: Element) {
  return fireEvent.contextMenu(target, { clientX: 40, clientY: 60 });
}

it('opens the row actions on a right-click and runs the chosen one', async () => {
  const onArchive = vi.fn();
  render(<Row onArchive={onArchive} />);
  const delivered = rightClick(screen.getByText('회의록 정리'));
  expect(delivered).toBe(false);
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  expect(screen.getByRole('menuitem', { name: '이름 변경' })).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('menuitem', { name: '보관' }));
  expect(onArchive).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
});

it('keeps the ⋯ button as its own way to the same actions', async () => {
  const onRename = vi.fn();
  render(<Row onRename={onRename} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '회의록 정리 작업' }));
  await waitFor(() => expect(screen.getAllByRole('menu')).toHaveLength(1));
  await user.click(screen.getByRole('menuitem', { name: '이름 변경' }));
  expect(onRename).toHaveBeenCalledOnce();
});

it('leaves a text field inside the row to the system menu', () => {
  render(<Row />);
  const delivered = rightClick(screen.getByRole('textbox', { name: '메모' }));
  expect(delivered).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('does not open a second list from a right-click inside the open ⋯ list', async () => {
  render(<Row />);
  await userEvent.setup().click(screen.getByRole('button', { name: '회의록 정리 작업' }));
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  rightClick(screen.getByRole('menuitem', { name: '보관' }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.getAllByRole('menu')).toHaveLength(1);
});

it('opens nothing while disabled, and the system menu stays', () => {
  render(<Row disabled />);
  const delivered = rightClick(screen.getByText('회의록 정리'));
  expect(delivered).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('closes on Escape', async () => {
  render(<Row />);
  rightClick(screen.getByTestId('row'));
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  await userEvent.setup().keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
});

it('leaves the system menu where the host says the place is not a target', () => {
  render(
    <ContextMenu>
      <ContextMenuTrigger
        onContextMenu={(event) => {
          if (!(event.target as Element).closest('[data-row]')) event.preventBaseUIHandler();
        }}
      >
        <span data-row="">회의록 정리</span>
        <span>빈 줄</span>
      </ContextMenuTrigger>
      <ContextMenuPopup>
        <MenuItem>보관</MenuItem>
      </ContextMenuPopup>
    </ContextMenu>,
  );
  expect(rightClick(screen.getByText('빈 줄'))).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  expect(rightClick(screen.getByText('회의록 정리'))).toBe(false);
});
