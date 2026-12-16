import {
  Button,
  Dialog,
  DialogContent,
  Select,
  SidebarProvider,
  Tooltip,
} from '@corral/react/components';
import { X } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  isProjectSection,
  SETTINGS_GROUPS,
  type SettingsSection,
  useSettingsNavigation,
} from './navigation.ts';
import { SettingsContent } from './SettingsContent.tsx';
import { SettingsFind } from './SettingsFind.tsx';
import { SettingsLeavePrompt } from './SettingsLifecycle.tsx';
import {
  SettingsNavigation,
  SettingsProjectPicker,
  useSettingsSectionLabel,
} from './SettingsNavigation.tsx';

const FOCUS_FALLBACKS = [
  '[data-testid="chat-composer"] textarea',
  '[role="tab"][aria-selected="true"]',
  '.app-sidebar-trigger',
  '[data-focus-region="sidebar"] a[aria-current="page"]',
  '.app-topbar-search',
];

/** Where focus goes when what opened settings is gone: the first of these that can be seen. */
function fallbackFocus(page: Document = document) {
  for (const selector of FOCUS_FALLBACKS)
    for (const element of page.querySelectorAll<HTMLElement>(selector))
      if (!element.closest('[data-settings-dialog]') && element.getClientRects().length)
        return element;
  return null;
}

/**
 * What opened settings can leave just after it closes, once the screen reads what was saved (a
 * connect notice, an empty state's link). For a moment after closing, focus that fell to the
 * page is handed to the screen instead.
 */
function keepFocusAfterClose(page: Document) {
  const view = page.defaultView;
  if (!view) return;
  let checks = 0;
  const timer = view.setInterval(() => {
    if (page.activeElement !== page.body && ++checks < 15) return;
    view.clearInterval(timer);
    if (page.activeElement === page.body && !page.querySelector('[data-settings-dialog]'))
      fallbackFocus(page)?.focus({ preventScroll: true });
  }, 100);
}

export function SettingsDialog({ section, inbox }: { section: SettingsSection; inbox: number }) {
  const navigation = useSettingsNavigation();
  const navigate = useNavigate();
  const t = useTranslations('SettingsDialog');
  const n = useTranslations('Navigation');
  const [generalVisit, setGeneralVisit] = useState(0);
  const [trigger] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const page = document;
    return () => keepFocusAfterClose(page);
  }, []);
  const projectScope = isProjectSection(section);
  // Sections that read the settings target project; on a narrow screen the picker joins them.
  const projectTarget = projectScope || section === 'harness' || section === 'diagnostics';
  const label = useSettingsSectionLabel();
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        const target = details.event.target;
        if (
          !open &&
          details.reason === 'escape-key' &&
          target instanceof Element &&
          target.closest(
            '[data-slot="select-popup"], [data-slot="menu-popup"], [data-slot="popover-popup"]',
          )
        ) {
          details.cancel();
          return;
        }
        if ('isComposing' in details.event && details.event.isComposing) {
          details.cancel();
          return;
        }
        if (!open) navigation.close?.();
      }}
    >
      <DialogContent
        data-settings-dialog
        aria-label={t('title')}
        className="settings-dialog flex h-[min(820px,90dvh)] w-[min(1120px,94vw)] max-w-none flex-col overflow-hidden p-0 max-sm:h-[100dvh] max-sm:w-full max-sm:rounded-none"
        showCloseButton={false}
        initialFocus={() => {
          const found = document.querySelector<HTMLElement>(
            '[data-settings-dialog] [data-settings-match]',
          );
          if (found) return found;
          const active = document.querySelector<HTMLElement>(
            '[data-settings-dialog] [data-sidebar="menu-button"][data-active="true"]',
          );
          return active?.getClientRects().length
            ? active
            : (document.querySelector<HTMLElement>('[data-settings-dialog] button[aria-label]') ??
                false);
        }}
        finalFocus={() =>
          trigger?.isConnected && trigger !== document.body && trigger.getClientRects().length
            ? trigger
            : (fallbackFocus() ?? false)
        }
      >
        {/* Wide enough that no section name is cut, in English or Korean. */}
        <SidebarProvider persist={false} shortcut={null} width="15.5rem" className="h-full min-h-0">
          <div className="hidden h-full shrink-0 sm:block">
            <SettingsNavigation inbox={inbox} />
          </div>
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <Tooltip content={t('close')}>
              <Button
                variant="ghost"
                size="icon-compact"
                className="absolute top-3 right-3 z-10"
                aria-label={t('close')}
                onClick={() => navigation.close?.()}
              >
                <X />
              </Button>
            </Tooltip>
            <div className="flex shrink-0 flex-col gap-3 px-6 pt-5 pb-3 pr-12 sm:hidden">
              <h2 className="text-title">{t('title')}</h2>
              <Select
                label={t('title')}
                value={section}
                options={SETTINGS_GROUPS.flatMap((group) =>
                  group.items.map((value) => ({ value, label: label(value), group: n(group.id) })),
                )}
                onValueChange={(value) => void navigate(navigation.link(value))}
              />
              {projectTarget ? <SettingsProjectPicker /> : null}
            </div>
            <SettingsFind reopenGeneral={() => setGeneralVisit((visit) => visit + 1)} />
            <div className="min-h-0 min-w-0 flex-1">
              <SettingsContent
                key={`${section}:${projectScope ? (navigation.projectId ?? '') : ''}:${section === 'general' ? generalVisit : ''}`}
                section={section}
              />
            </div>
          </div>
        </SidebarProvider>
        <SettingsLeavePrompt />
      </DialogContent>
    </Dialog>
  );
}
