import type { ListedSession, ProjectSummary } from '@corral/core';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useRef } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisterCommands } from '../commandRegistry.ts';
import { desktop } from '../desktop.tsx';
import { remembered } from '../pages/Workbench.tsx';
import { shortcutLabel } from '../shortcuts.ts';
import { holdRegion, regionOf } from './regionFocus.ts';
import {
  SIDEBAR_COLLAPSED,
  sessionJumpTarget,
  sessionStepTarget,
  sidebarSessionOrder,
} from './sessionOrder.ts';

/** Mod+1–9 opens the current project's Nth session in sidebar order (desktop only). */
export function useSessionJump(sessions: ListedSession[], projectId: string | undefined) {
  const ts = useTranslations('Shortcuts');
  const tp = useTranslations('CommandPalette');
  const navigate = useNavigate();
  const current = useRef({ sessions, projectId });
  current.current = { sessions, projectId };
  const any = Boolean(projectId && sessions.some((s) => s.projectId === projectId));
  useRegisterCommands(
    'session-jump',
    desktop
      ? [
          {
            id: 'session:jump',
            title: ts('sessionJump'),
            group: tp('groups.sessions'),
            shortcutId: 'session.jump',
            shortcut: shortcutLabel('session.jump'),
            disabled: !any,
            run: () => {},
            jump: (digit) => {
              const target = sessionJumpTarget(
                current.current.sessions,
                current.current.projectId,
                digit,
              );
              if (target)
                void navigate({
                  to: '/sessions/$sessionId',
                  params: { sessionId: target.sessionId },
                });
            },
          },
        ]
      : [],
  );
}

const openSession = (path: string) => /^\/sessions\/([^/]+)/.exec(path)?.[1];

export function useSessionStep(
  projects: readonly ProjectSummary[],
  sessions: ListedSession[],
  path: string,
) {
  const ts = useTranslations('Shortcuts');
  const tp = useTranslations('CommandPalette');
  const navigate = useNavigate();
  const router = useRouter();
  const current = useRef({ projects, sessions, path });
  current.current = { projects, sessions, path };
  const here = openSession(path);
  const elsewhere = sessions.some(
    (session) => !session.triage?.settled && session.sessionId !== here,
  );
  const step = (by: 1 | -1) => () => {
    const now = current.current;
    const target = sessionStepTarget(
      sidebarSessionOrder(
        now.projects,
        now.sessions,
        remembered<Record<string, boolean>>(SIDEBAR_COLLAPSED, {}),
      ),
      openSession(now.path),
      by,
    );
    if (!target) return;
    const region = regionOf(document.activeElement);
    void navigate({ to: '/sessions/$sessionId', params: { sessionId: target } });
    if (region)
      holdRegion(
        region,
        () =>
          router.state.status === 'idle' &&
          openSession(router.state.resolvedLocation?.pathname ?? '') === target,
      );
  };
  useRegisterCommands('session-step', [
    {
      id: 'session:previous',
      title: ts('sessionPrevious'),
      group: tp('groups.sessions'),
      shortcutId: 'session.previous',
      shortcut: shortcutLabel('session.previous'),
      disabled: !elsewhere,
      run: step(-1),
    },
    {
      id: 'session:next',
      title: ts('sessionNext'),
      group: tp('groups.sessions'),
      shortcutId: 'session.next',
      shortcut: shortcutLabel('session.next'),
      disabled: !elsewhere,
      run: step(1),
    },
  ]);
}
