import { Button, cn, Select, SidebarProvider, Tooltip } from '@corral/react/components';
import { ArrowLeft } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { type KeyboardEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { desktop, onTopbarDoubleClick } from '../desktop.tsx';
import { projectName } from '../projects.ts';
import { holdPages } from './browser/overlap.ts';
import { dropCheck } from './checkHandoff.ts';
import { SETTINGS_GROUPS, type SettingsSection, useSettingsNavigation } from './navigation.ts';
import { SettingsContent } from './SettingsContent.tsx';
import { SettingsFind } from './SettingsFind.tsx';
import { SettingsLeavePrompt } from './SettingsLifecycle.tsx';
import { SettingsNavigation, useSettingsSectionLabel } from './SettingsNavigation.tsx';

const FOCUS_FALLBACKS = [
  '[data-testid="chat-composer"] textarea',
  '[role="tab"][aria-selected="true"]',
  '.app-sidebar-trigger',
  '[data-focus-region="sidebar"] a[aria-current="page"]',
  '[data-app-search]',
];
const SCREEN = '[data-settings-screen]';
const LAYER =
  '[role="dialog"], [role="alertdialog"], [data-slot="select-popup"], [data-slot="menu-popup"], [data-slot="popover-popup"]';

/** Where focus goes when what opened settings is gone: the first of these that can be seen. */
function fallbackFocus(opener: Element | null) {
  if (opener?.hasAttribute('data-first-connection')) {
    const next =
      document.querySelector<HTMLElement>('[data-first-setup] :is(button:enabled, a)') ??
      document.querySelector<HTMLElement>('[data-testid="project-request"] textarea');
    if (usable(next)) return next;
  }
  for (const selector of FOCUS_FALLBACKS)
    for (const element of document.querySelectorAll<HTMLElement>(selector))
      if (!element.closest(SCREEN) && element.getClientRects().length) return element;
  return null;
}

const usable = (element: Element | null) =>
  element instanceof HTMLElement &&
  element.isConnected &&
  element !== document.body &&
  element.getClientRects().length > 0
    ? element
    : null;

/**
 * What opened settings can leave just after they close, once the screen reads what was saved (a
 * connect notice, an empty state's link). For a moment, focus that fell to the page is handed to
 * the screen instead.
 */
function returnFocus(opener: Element | null) {
  const view = document.defaultView;
  if (!view) return;
  let checks = 0;
  const settle = () => {
    if (
      typeof document === 'undefined' ||
      document.defaultView !== view ||
      document.querySelector(SCREEN)
    )
      return true;
    if (document.activeElement === document.body)
      (usable(opener) ?? fallbackFocus(opener))?.focus({ preventScroll: true });
    return ++checks > 15;
  };
  view.setTimeout(() => {
    if (settle()) return;
    const timer = view.setInterval(() => {
      if (settle()) view.clearInterval(timer);
    }, 100);
  });
}

/** Focus enters with the screen and goes back to what opened it. StrictMode holds a screen twice. */
let opener: Element | null = null;
function holdScreen(screen: HTMLElement | null) {
  if (!screen) return;
  const release = holdPages();
  const firstConnection = screen.hasAttribute('data-from-first-request')
    ? document.querySelector('[data-first-connection]')
    : null;
  if (!screen.contains(document.activeElement)) {
    opener = document.activeElement;
    (
      screen.querySelector<HTMLElement>('[data-settings-match]') ??
      screen.querySelector<HTMLElement>('[data-sidebar="menu-button"][data-active="true"]') ??
      screen
    ).focus({ preventScroll: true });
  }
  const leaveWithoutFocus = (event: globalThis.KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.target !== document.body) return;
    if (event.isComposing || event.keyCode === 229 || document.querySelector(LAYER)) return;
    screen.focus({ preventScroll: true });
    screen.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
  };
  document.addEventListener('keydown', leaveWithoutFocus);
  return () => {
    document.removeEventListener('keydown', leaveWithoutFocus);
    release();
    returnFocus(firstConnection ?? opener);
    queueMicrotask(() => {
      if (!screen.isConnected) dropCheck();
    });
  };
}

export function SettingsScreen({
  section,
  inbox,
  narrow,
  width,
}: {
  section: SettingsSection;
  inbox: number;
  narrow: boolean;
  width: number;
}) {
  const navigation = useSettingsNavigation();
  const navigate = useNavigate();
  const t = useTranslations('SettingsDialog');
  const n = useTranslations('Navigation');
  const p = useTranslations('Projects');
  const label = useSettingsSectionLabel();
  const [generalVisit, setGeneralVisit] = useState(0);
  const [query, setQuery] = useState('');
  const leave = () => navigation.close?.();
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.target instanceof Element && event.target.closest(LAYER)) return;
    event.preventDefault();
    if (query) setQuery('');
    else leave();
  };
  const find = (
    <SettingsFind
      query={query}
      setQuery={setQuery}
      reopenGeneral={() => setGeneralVisit((visit) => visit + 1)}
    />
  );
  const project = navigation.projects.find((item) => item.projectId === navigation.projectId);
  const here = section !== 'project' ? section : project ? `project:${project.projectId}` : '';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves the screen from anywhere in it.
    <div
      ref={holdScreen}
      data-settings-screen=""
      data-from-first-request={navigation.candidate === 'first-request' ? '' : undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onDoubleClick={({ target }) =>
        target instanceof Element &&
        target.classList.contains('app-topbar') &&
        onTopbarDoubleClick({ target, currentTarget: target })
      }
      className="app-shell fixed inset-0 z-30 outline-none transition-opacity duration-(--duration-moderate) starting:opacity-0 motion-reduce:transition-none"
    >
      <SidebarProvider
        persist={false}
        shortcut={null}
        mobileBreakpoint={0}
        width={`${width}px`}
        className="min-h-0"
      >
        {narrow ? null : <SettingsNavigation inbox={inbox} onLeave={leave} find={find} />}
        <div
          data-focus-region="page"
          className={cn(
            'app-main relative overflow-hidden bg-background',
            !narrow && ['m-2 ml-0 bg-surface-2 shadow-surface-2', 'rounded-xl'],
          )}
        >
          {narrow ? (
            <>
              <div className="app-topbar">
                <Tooltip content={t('close')}>
                  <Button
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t('close')}
                    onClick={leave}
                  >
                    <ArrowLeft />
                  </Button>
                </Tooltip>
                <Select
                  label={t('title')}
                  variant="chip"
                  value={here}
                  placeholder={n('project')}
                  options={[
                    ...SETTINGS_GROUPS.flatMap((group) =>
                      group.items.map((value) => ({
                        value: value as string,
                        label: label(value),
                        group: n(group.id),
                      })),
                    ),
                    ...navigation.projects.map((project) => ({
                      value: `project:${project.projectId}`,
                      label: projectName(project, p('defaultName')),
                      group: n('project'),
                    })),
                  ]}
                  onValueChange={(value) => {
                    const project = value.startsWith('project:') ? value.slice(8) : undefined;
                    void navigate(
                      project
                        ? navigation.link('project', project)
                        : navigation.link(value as SettingsSection),
                    );
                  }}
                />
              </div>
              <div className="shrink-0 px-4 pt-3">{find}</div>
            </>
          ) : desktop ? (
            <div className="app-topbar border-b-0" />
          ) : null}
          <div className="isolate min-h-0 min-w-0 flex-1">
            <SettingsContent
              key={`${here}:${section === 'general' ? generalVisit : ''}`}
              section={section}
            />
          </div>
        </div>
      </SidebarProvider>
      <SettingsLeavePrompt />
    </div>
  );
}
