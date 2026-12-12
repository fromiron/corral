import type { AutoModelChoice, PermissionMode, TextAttachment } from '@corral/contracts';
import { textAttachmentKey } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import type { RegisteredRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { StudioServices } from '../services.tsx';
import {
  type ComposerDraft,
  parseComposerDraft,
  readComposerDraft,
  serializeComposerDraft,
  writeComposerDraft,
} from './sessionDraft.ts';
import type { ProfileInfo } from './useModels.ts';
import type { FolderState } from './WorkFolderNotice.tsx';

export const firstDraftKey = (services: StudioServices, projectId: string) =>
  `corral:first-request:v1:${services.workspaceId ?? services.mode}:${projectId}`;

export function readFirstDraft(services: StudioServices, projectId: string) {
  try {
    const value = JSON.parse(localStorage.getItem(firstDraftKey(services, projectId)) ?? 'null');
    if (typeof value !== 'string') return null;
    const { text, attachments } = parseComposerDraft(value);
    return text || attachments?.length
      ? { text, attachments, intent: null, target: null, targetLabel: null, references: [] }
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
  writeComposerDraft(session.sessionId, draft);
  if (serializeComposerDraft(readComposerDraft(session.sessionId)) !== snapshot) return false;
  try {
    const key = firstDraftKey(services, session.projectId);
    if (localStorage.getItem(key) === JSON.stringify(snapshot)) localStorage.removeItem(key);
  } catch {
    return true;
  }
  return true;
}

export interface RequestScope {
  model: AutoModelChoice;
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
    model.modelProfile,
    model.reasoning,
    profile?.provider,
    profile?.modelId,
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
      session.corralId ||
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
