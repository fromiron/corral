import type { PermissionMode, TextAttachment } from '@corral/contracts';
import { canonicalJson, ModelChoice, textAttachmentKey } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import type { RegisteredRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { StudioServices } from '../services.tsx';
import {
  type ComposerDraft,
  initializeComposerDraft,
  parseComposerDraft,
  serializeComposerDraft,
} from './sessionDraft.ts';
import type { ProfileInfo } from './useModels.ts';
import type { FolderState } from './WorkFolderNotice.tsx';

export const firstDraftKey = (services: StudioServices, projectId: string) =>
  `corral:first-request:v1:${services.workspaceId ?? services.mode}:${projectId}`;

export const firstChoiceKey = (services: StudioServices, projectId: string) =>
  firstDraftKey(services, projectId) + ':choice';

export function firstChoice(value: unknown): ModelChoice | null {
  return ModelChoice.safeParse(value).data ?? null;
}

export function readFirstChoice(services: StudioServices, projectId: string) {
  try {
    const saved = localStorage.getItem(firstChoiceKey(services, projectId));
    return firstChoice(JSON.parse(saved ?? 'null'));
  } catch {
    return null;
  }
}

export function forgetFirstChoice(
  services: StudioServices,
  projectId: string,
  transferred: ModelChoice,
) {
  const kept = readFirstChoice(services, projectId);
  if (!kept || canonicalJson(kept) !== canonicalJson(transferred)) return;
  try {
    localStorage.removeItem(firstChoiceKey(services, projectId));
  } catch {}
}

const creationKey = (services: StudioServices, projectId: string) =>
  firstDraftKey(services, projectId) + ':creation';
type FirstCreation = { operationId: string; title: string };

export function pendingFirstCreation(
  services: StudioServices,
  projectId: string,
): FirstCreation | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(creationKey(services, projectId)) ?? 'null');
    if (
      typeof value?.operationId === 'string' &&
      /^first_[a-f\d-]{36}$/.test(value.operationId) &&
      typeof value.title === 'string'
    )
      return { operationId: value.operationId, title: value.title };
  } catch {
    return null;
  }
  return null;
}

export function firstCreation(services: StudioServices, projectId: string, title: string) {
  const pending = pendingFirstCreation(services, projectId) ?? {
    operationId: `first_${crypto.randomUUID()}`,
    title,
  };
  try {
    sessionStorage.setItem(creationKey(services, projectId), JSON.stringify(pending));
  } catch {}
  return { projectId, autoTitle: true, ...pending };
}

export function forgetFirstCreation(
  services: StudioServices,
  projectId: string,
  operationId: string,
) {
  if (pendingFirstCreation(services, projectId)?.operationId !== operationId) return;
  try {
    sessionStorage.removeItem(creationKey(services, projectId));
  } catch {}
}

export function readFirstDraft(services: StudioServices, projectId: string) {
  try {
    const value = JSON.parse(localStorage.getItem(firstDraftKey(services, projectId)) ?? 'null');
    if (typeof value !== 'string') return null;
    const { text, attachments } = parseComposerDraft(value);
    return text || attachments?.length
      ? {
          text,
          attachments,
          references: [],
        }
      : null;
  } catch {
    return null;
  }
}

export function transferFirstDraft(
  services: StudioServices,
  session: WorkSession,
  draft: ComposerDraft,
) {
  const snapshot = serializeComposerDraft(draft);
  if (!initializeComposerDraft(session.sessionId, draft)) return false;
  try {
    const key = firstDraftKey(services, session.projectId);
    if (localStorage.getItem(key) === JSON.stringify(snapshot)) localStorage.removeItem(key);
  } catch {
    return true;
  }
  return true;
}

export interface RequestScope {
  model: ModelChoice;
  profile: ProfileInfo | undefined;
  folder: {
    bindingId: string | null;
    git: boolean;
    missing: boolean;
    setupRevision: number | null;
  };
  permission: PermissionMode | null;
  text: string;
  attachments: TextAttachment[];
}

function key(scope: RequestScope) {
  const { model, profile, folder, permission, text, attachments } = scope;
  return JSON.stringify([
    model.externalAgent
      ? canonicalJson(model.externalAgent)
      : [model.modelProfile, model.reasoning, profile?.provider, profile?.modelId],
    folder.bindingId,
    folder.git,
    folder.missing,
    folder.setupRevision,
    permission,
    text,
    attachments.map(textAttachmentKey),
  ]);
}

type FirstRequest = {
  sessionId: string;
  projectId: string;
  revision: number;
  key: string;
  clear: () => void;
};
const requests = new WeakMap<RegisteredRouter, FirstRequest>();

export function beginFirstSend(
  router: RegisteredRouter,
  session: WorkSession,
  scope: RequestScope,
) {
  requests.get(router)?.clear();
  const unsubscribe = router.subscribe('onBeforeNavigate', ({ toLocation }) => {
    if (
      toLocation.pathname === `/sessions/${session.sessionId}` &&
      !('settings' in toLocation.search)
    )
      return;
    clear();
  });
  const clear = () => {
    unsubscribe();
    if (requests.get(router)?.clear === clear) requests.delete(router);
  };
  requests.set(router, {
    sessionId: session.sessionId,
    projectId: session.projectId,
    revision: session.revision,
    key: key(scope),
    clear,
  });
  return clear;
}

export function useFirstSend({
  router,
  session,
  folder,
  ready,
  blocked,
  send,
  hold,
  ...values
}: Omit<RequestScope, 'folder'> & {
  router: RegisteredRouter;
  session: WorkSession;
  folder: FolderState;
  ready: boolean;
  blocked: boolean;
  send: () => void;
  hold: () => void;
}) {
  useEffect(() => {
    const request = requests.get(router);
    if (!request || request.sessionId !== session.sessionId) return;
    if (!ready && !blocked) return;
    request.clear();
    const current = key({
      ...values,
      folder: {
        bindingId: folder.bindingId ?? null,
        git: folder.git,
        missing: folder.access === 'missing',
        setupRevision: folder.setupRevision ?? null,
      },
    });
    if (
      blocked ||
      router.state.location.search.settings ||
      session.projectId !== request.projectId ||
      session.revision !== request.revision ||
      session.archivedAt ||
      session.entries.length ||
      request.key !== current
    ) {
      hold();
      return;
    }
    send();
  });
}
