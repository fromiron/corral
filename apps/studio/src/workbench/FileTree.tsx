import { useSize } from '@corral/react/components';
import { ChevronRight, FileText, Folder, FolderOpen } from '@corral/react/icons';
import { useVirtualizer } from '@tanstack/react-virtual';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { TreeRow } from './fileTree.ts';
import { useVirtualRowFocus, virtualRows } from './virtualRows.ts';

const findTreeRow = (container: HTMLElement | null, path: string) =>
  [...(container?.querySelectorAll<HTMLElement>('[data-tree-path]') ?? [])].find(
    (item) => item.dataset.treePath === path,
  );

/**
 * The Files tree (WAI-ARIA tree view). One row takes Tab; arrows move, Right/Left open and close
 * folders or step in and out, Home/End jump, Enter opens a file or toggles a folder. Rows are
 * virtualized, so each carries its level and position for assistive technology.
 */
export function FileTree({
  label,
  rows,
  active,
  onOpen,
  onToggle,
  reveal,
  notes,
}: {
  label: string;
  rows: TreeRow[];
  /** A short note at the end of a file's row, e.g. the run that made it. */
  notes?: ReadonlyMap<string, string>;
  /** The file shown now, marked selected. */
  active: string | null;
  onOpen(path: string): void;
  onToggle(path: string, open: boolean): void;
  /** A row to scroll to and focus once it is shown, e.g. a folder chosen in quick open. */
  reveal?: { path: string; seq: number } | null;
}) {
  const t = useTranslations('Files');
  const scroll = useRef<HTMLDivElement>(null);
  // A row is control high at the interface density, its name in the step's body text.
  const size = useSize();
  const row = size.controlHeight;
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => row,
    overscan: 8,
  });
  // A density change moves every row; sizes already placed are dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row height is the trigger.
  useEffect(() => virtual.measure?.(), [row]);
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const focusVisibleRow = useVirtualRowFocus(pending);
  const { mounted, visible } = virtualRows(virtual);
  const stop =
    visible.find((item) => rows[item.index]?.path === focusPath) ??
    visible.find((item) => rows[item.index]?.path === active) ??
    visible[0];
  // A moved focus lands once its row is rendered; a far row is scrolled in first.
  useEffect(() => {
    const path = pending.current;
    if (!path) return;
    const row = findTreeRow(scroll.current, path);
    if (row) {
      pending.current = null;
      row.focus();
    }
  });
  const revealed = useRef(0);
  useEffect(() => {
    if (!reveal || revealed.current === reveal.seq) return;
    const index = rows.findIndex((row) => row.path === reveal.path);
    if (index === -1) return;
    revealed.current = reveal.seq;
    setFocusPath(reveal.path);
    virtual.scrollToIndex?.(index, { align: 'auto' });
    const row = findTreeRow(scroll.current, reveal.path);
    if (row) {
      pending.current = null;
      row.focus();
      return;
    }
    pending.current = reveal.path;
  }, [reveal, rows, virtual]);
  const move = (index: number) => {
    const targetIndex = Math.max(0, Math.min(rows.length - 1, index));
    const row = rows[targetIndex];
    if (!row) return;
    setFocusPath(row.path);
    virtual.scrollToIndex?.(targetIndex);
    const element = findTreeRow(scroll.current, row.path);
    if (element) {
      pending.current = null;
      element.focus();
      return;
    }
    pending.current = row.path;
  };
  const activate = (row: TreeRow) => {
    setFocusPath(row.path);
    if (row.kind === 'folder') onToggle(row.path, !row.expanded);
    else onOpen(row.path);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>, row: TreeRow, index: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(rows.length - 1);
        break;
      case 'ArrowRight':
        if (row.kind !== 'folder') return;
        if (!row.expanded) onToggle(row.path, true);
        else if (rows[index + 1]?.parent === row.path) move(index + 1);
        break;
      case 'ArrowLeft':
        if (row.kind === 'folder' && row.expanded) onToggle(row.path, false);
        else if (row.parent) move(rows.findIndex((item) => item.path === row.parent));
        else return;
        break;
      // Space keeps the button's own activation on key up.
      case 'Enter':
        activate(row);
        break;
      default:
        return;
    }
    event.preventDefault();
  };
  return (
    <div
      ref={scroll}
      role="tree"
      aria-label={label}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && !event.currentTarget.contains(next)) pending.current = null;
      }}
      className="max-h-[70dvh] min-h-44 flex-1 overflow-auto overscroll-contain"
    >
      <div role="none" style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {mounted.map((item) => {
          const row = rows[item.index];
          if (!row) return null;
          const folder = row.kind === 'folder';
          const Icon = folder ? (row.expanded ? FolderOpen : Folder) : FileText;
          return (
            <button
              key={row.path}
              ref={item.index === stop?.index ? focusVisibleRow : undefined}
              type="button"
              role="treeitem"
              data-tree-path={row.path}
              title={row.path}
              tabIndex={item.index === stop?.index ? 0 : -1}
              aria-level={row.level}
              aria-posinset={row.posInSet}
              aria-setsize={row.setSize}
              aria-expanded={folder ? row.expanded : undefined}
              aria-selected={row.path === active}
              aria-busy={row.loading || undefined}
              onClick={() => activate(row)}
              onKeyDown={(event) => onKeyDown(event, row, item.index)}
              onFocus={() => setFocusPath(row.path)}
              style={{
                position: 'absolute',
                top: item.start,
                left: 0,
                width: '100%',
                height: item.size,
                paddingInlineStart: `${0.25 + (row.level - 1) * 0.875}rem`,
              }}
              className={`flex items-center gap-1.5 rounded-lg pr-2 text-left ${size.text} text-foreground transition-colors duration-(--duration-fast) ${row.path === active ? 'bg-tint hover:bg-tint-hover' : 'hover:bg-hover'}`}
            >
              <ChevronRight
                size={size.icon}
                aria-hidden
                className={`shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) motion-reduce:transition-none ${folder ? '' : 'invisible'} ${row.expanded ? 'rotate-90' : ''}`}
              />
              <Icon size={size.icon} aria-hidden className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{row.name}</span>
              {row.loading ? (
                <span className="ml-auto shrink-0 text-muted-foreground">{t('folderLoading')}</span>
              ) : row.failed ? (
                <span className="ml-auto shrink-0 text-destructive">{t('folderFailed')}</span>
              ) : row.truncated ? (
                <span className="ml-auto shrink-0 text-muted-foreground">
                  {t('folderTruncated')}
                </span>
              ) : !folder && notes?.has(row.path) ? (
                <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                  {notes.get(row.path)}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
