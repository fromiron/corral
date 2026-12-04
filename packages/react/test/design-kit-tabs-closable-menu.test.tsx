import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { File, GitCompare, Play } from 'lucide-react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { MenuItem } from '../src/components/ui/menu.tsx';
import { TabsClosable, type TabsClosableTab } from '../src/components/ui/tabs-closable.tsx';

// features/context-menu.md: a right-click on a tab opens that tab's list where the host gives
// one, without selecting the tab; the strip's other places keep the system menu.

const sample: TabsClosableTab[] = [
  { id: 'files', label: '파일', icon: File },
  { id: 'changes', label: '변경', icon: GitCompare },
  { id: 'run-1', label: '실행 #1', shortLabel: '#1', icon: Play },
];

function Strip({
  onSelect = () => {},
  onPick = () => {},
  menu = true,
}: {
  onSelect?: (id: string) => void;
  onPick?: (id: string) => void;
  menu?: boolean;
}) {
  const [selected, setSelected] = useState('files');
  return (
    <TabsClosable
      aria-label="패널"
      idPrefix="panel"
      tabs={sample}
      selectedId={selected}
      onSelect={(id) => {
        setSelected(id);
        onSelect(id);
      }}
      onClose={() => {}}
      closeLabel={(tab) => `${tab.label} 닫기`}
      trailing={<button type="button">더하기</button>}
      tabMenu={menu ? (tab) => <MenuItem onClick={() => onPick(tab.id)}>닫기</MenuItem> : undefined}
    />
  );
}

const rightClick = (target: Element) => fireEvent.contextMenu(target, { clientX: 30, clientY: 12 });

it("opens the right-clicked tab's list and leaves the selection alone", async () => {
  const onSelect = vi.fn();
  const onPick = vi.fn();
  render(<Strip onSelect={onSelect} onPick={onPick} />);
  expect(rightClick(screen.getByRole('tab', { name: '변경' }))).toBe(false);
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  expect(onSelect).not.toHaveBeenCalled();
  // The open list holds the page, so the strip is out of the accessibility tree meanwhile.
  expect(screen.getByRole('tab', { name: '파일', hidden: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await userEvent.setup().click(screen.getByRole('menuitem', { name: '닫기' }));
  expect(onPick).toHaveBeenCalledWith('changes');
});

it("opens the tab's list from its close control too", async () => {
  const onPick = vi.fn();
  render(<Strip onPick={onPick} />);
  rightClick(screen.getByRole('button', { name: '실행 #1 닫기', hidden: true }));
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  await userEvent.setup().click(screen.getByRole('menuitem', { name: '닫기' }));
  expect(onPick).toHaveBeenCalledWith('run-1');
});

it('keeps the system menu beside the tabs', () => {
  render(<Strip />);
  expect(rightClick(screen.getByRole('button', { name: '더하기' }))).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('keeps the system menu on a tab when the host gives no list', () => {
  render(<Strip menu={false} />);
  expect(rightClick(screen.getByRole('tab', { name: '변경' }))).toBe(true);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

it('gives the focus to the tab the list was opened on when the list closes with nothing chosen', async () => {
  render(<Strip />);
  const user = userEvent.setup();
  screen.getByRole('button', { name: '더하기' }).focus();
  rightClick(screen.getByRole('tab', { name: '변경' }));
  await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole('tab', { name: '변경' })).toHaveFocus());
});
