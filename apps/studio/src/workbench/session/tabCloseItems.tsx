import { MenuItem, tabsClosableIds } from '@corral/react/components';

export function tabCloseItems<Key extends string>({
  t,
  idPrefix,
  id,
  stripOrder,
  onClose,
  onCloseMany,
}: {
  t: (key: 'closeTab' | 'closeOthers' | 'closeRight') => string;
  idPrefix: string;
  id: Key;
  stripOrder: readonly Key[];
  onClose: (id: Key) => void;
  onCloseMany: (ids: Key[], from: Key) => void;
}) {
  const others = stripOrder.filter((item) => item !== id);
  const right = stripOrder.slice(stripOrder.indexOf(id) + 1);
  const fromItsTab = (act: () => void) => () => {
    document.getElementById(tabsClosableIds(idPrefix, id).tab)?.focus();
    act();
  };
  return (
    <>
      <MenuItem onClick={fromItsTab(() => onClose(id))}>{t('closeTab')}</MenuItem>
      <MenuItem disabled={others.length === 0} onClick={fromItsTab(() => onCloseMany(others, id))}>
        {t('closeOthers')}
      </MenuItem>
      <MenuItem disabled={right.length === 0} onClick={fromItsTab(() => onCloseMany(right, id))}>
        {t('closeRight')}
      </MenuItem>
    </>
  );
}
