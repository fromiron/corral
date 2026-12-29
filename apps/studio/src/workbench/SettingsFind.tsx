import { Button, SidebarSearchField } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { type KeyboardEvent, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { desktop } from '../desktop.tsx';
import { useLocale } from '../locale.tsx';
import { useServices } from '../services.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { useConfirmSettingsLeave } from './SettingsLifecycle.tsx';
import { useSettingsSectionLabel } from './SettingsNavigation.tsx';
import { findSettings } from './settingsIndex.ts';
import { focusSettingsRow } from './settingsRowTarget.ts';

export function SettingsFind({
  query,
  setQuery,
  reopenGeneral,
}: {
  query: string;
  setQuery: (query: string) => void;
  reopenGeneral: () => void;
}) {
  const confirmLeave = useConfirmSettingsLeave();
  const t = useTranslations('SettingsDialog');
  const { locale } = useLocale();
  const navigation = useSettingsNavigation();
  const navigate = useNavigate();
  const services = useServices();
  const label = useSettingsSectionLabel();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const results = findSettings(query, {
    desktop: Boolean(desktop),
    server: services.mode === 'server',
    project: Boolean(navigation.projectId && services.workspaces),
    serverVersion: Boolean(services.serverVersion),
    models: Boolean(services.models && services.live),
    tools: Boolean(services.harnesses),
  });
  const sections = [...new Set(results.map((item) => item.section))];
  const choose = async (item: (typeof results)[number]) => {
    const sameSection = navigation.section === item.section;
    if (
      sameSection &&
      item.section === 'general' &&
      document.querySelector('[data-settings-screen] [data-theme-editor]')
    ) {
      if (!(await confirmLeave())) return;
      reopenGeneral();
    }
    if (list.current?.contains(document.activeElement))
      input.current?.focus({ preventScroll: true });
    setQuery('');
    const key = `row:${item.id}`;
    if (navigation.item === key && navigation.section === item.section) {
      const target = document.querySelector<HTMLElement>(
        '[data-settings-screen] [data-settings-match]',
      );
      if (target) {
        focusSettingsRow(target);
        return;
      }
      const tab = document.querySelector<HTMLButtonElement>(
        `[data-settings-screen] [data-settings-tab="${item.id}"]`,
      );
      if (tab) {
        const panel = tab.getAttribute('aria-controls');
        tab.click();
        if (panel)
          requestAnimationFrame(() => {
            const row = document.getElementById(panel);
            if (row?.dataset.settingsMatch === item.id && !row.hidden) focusSettingsRow(row);
          });
        return;
      }
    }
    await navigate({
      ...navigation.link(item.section, navigation.projectId, key),
      ...(sameSection ? { search: true } : {}),
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      input.current?.focus();
    } else if (event.key === 'Enter' && event.target === input.current && results[0]) {
      event.preventDefault();
      void choose(results[0]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = Array.from(list.current?.querySelectorAll('button') ?? []);
      if (!buttons.length) return;
      event.preventDefault();
      const next =
        buttons.indexOf(event.target as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) input.current?.focus();
      else buttons[Math.min(next, buttons.length - 1)]?.focus();
    }
  };
  return (
    <search aria-label={t('findSetting')} className="relative z-10">
      <div className="[&_input:not(:hover,:focus)]:bg-hover">
        <SidebarSearchField
          onKeyDown={onKeyDown}
          ref={input}
          type="search"
          shortcut={null}
          aria-label={t('findSetting')}
          placeholder={t('findSetting')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {query.trim() ? (
        <div className="absolute top-full left-0 mt-1 max-h-96 w-full min-w-72 overflow-auto rounded-lg border border-border bg-card p-1 shadow-surface-4">
          {results.length ? (
            <ul ref={list} className="m-0 list-none p-0">
              {sections.map((section) => (
                <li key={section}>
                  <p className="mx-2 my-1 text-caption text-muted-foreground">{label(section)}</p>
                  <ul className="m-0 list-none p-0">
                    {results
                      .filter((item) => item.section === section)
                      .map((item) => (
                        <li key={item.id}>
                          <Button
                            variant="ghost"
                            size="row"
                            className="w-full"
                            aria-label={`${item.labels[locale]} (${label(section)})`}
                            onKeyDown={onKeyDown}
                            onClick={() => void choose(item)}
                          >
                            {item.labels[locale]}
                          </Button>
                        </li>
                      ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status" className="m-2 text-body text-muted-foreground">
              {t('noSettings')}
            </p>
          )}
        </div>
      ) : null}
    </search>
  );
}
