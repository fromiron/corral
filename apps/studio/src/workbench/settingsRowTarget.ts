import { createContext, useContext } from 'react';
import { useSettingsNavigation } from './navigation.ts';

export function focusSettingsRow(node: HTMLElement | null) {
  if (!node) return;
  if (node.tabIndex < 0 && !node.hasAttribute('tabindex')) node.tabIndex = -1;
  node.focus({ preventScroll: true });
  node.scrollIntoView?.({ block: 'nearest' });
}

export const SettingsRowFocus = createContext(focusSettingsRow);

export function settingsRowTarget(item: string | undefined, id: string, focus = focusSettingsRow) {
  return {
    'data-settings-row': id,
    ...(item === `row:${id}` ? { 'data-settings-match': id, ref: focus } : {}),
  };
}

export function useSettingsRowTarget() {
  const { item } = useSettingsNavigation();
  const focus = useContext(SettingsRowFocus);
  return (id: string) => settingsRowTarget(item, id, focus);
}
