import type { ModelChoice } from '@corral/contracts';
import type { SessionAdvisor, WorkSession } from '@corral/core';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { useExternalAgents } from '../../automation.ts';
import { modelChoiceFor, newConversationModel } from '../../modelChoice.ts';
import { usePreferences } from '../../preferences.ts';
import type { ProfileInfo } from '../../useModels.ts';
import type { Ref } from './send.ts';

export function useSessionSettings({
  session,
  profiles,
  busy,
  setBusy,
  setError,
  settingsSaving,
  mounted,
  failed,
}: {
  session: WorkSession;
  profiles: ProfileInfo[] | null;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null) => void;
  settingsSaving: Ref<boolean>;
  mounted: Ref<boolean>;
  failed: (message: string) => string;
}) {
  const { repository } = useServices();
  const router = useRouter();
  const [confirmed, setConfirmed] = useState<WorkSession | null>(null);
  const saved = confirmed && confirmed.revision > session.revision ? confirmed : session;
  const agents = useExternalAgents().value?.agents ?? [];
  const { newModel } = usePreferences();
  const choice = modelChoiceFor(
    saved.choice ?? newConversationModel(newModel, profiles, agents),
    profiles,
  );
  const autoStart = saved.autoStart;

  const save = async (patch: Partial<Pick<WorkSession, 'choice' | 'autoStart'>>) => {
    if (settingsSaving.current || busy) return false;
    settingsSaving.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await repository.updateSession(session.sessionId, {
        ...patch,
        expectedRevision: saved.revision,
      });
      if (!mounted.current) return false;
      if (!result.ok) throw new Error(result.message);
      setConfirmed(result.session);
      await router.invalidate();
      return true;
    } catch (failure) {
      if (mounted.current)
        setError(failed(failure instanceof Error ? failure.message : String(failure)));
      return false;
    } finally {
      settingsSaving.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  // The conversation's advisor (features/advisor.md "두는 곳" 대화): shown as the session's record
  // says, never before a save confirms it. While it saves, the composer is busy: Send, a second
  // press and the other settings wait for its answer. A conflict or a lost answer reads the session again and shows what it says; nothing is
  // sent again by itself. When that read fails too, the setting is not known: the screen says only
  // that, and a request first reads the session (a later read from anywhere also settles it).
  const tc = useTranslations('Composer');
  const [confirmedAdvisor, setConfirmedAdvisor] = useState<{
    revision: number;
    value: SessionAdvisor | null;
  } | null>(null);
  const advisor =
    confirmedAdvisor && confirmedAdvisor.revision > session.revision
      ? confirmedAdvisor.value
      : (session.advisor ?? null);
  const [advisorSaving, setAdvisorSaving] = useState(false);
  const [advisorProblem, setAdvisorProblem] = useState<string | null>(null);
  // The session as it was read when the setting became unknown; another read of it settles it.
  const [unknownSince, setUnknownSince] = useState<WorkSession | null>(null);
  const advisorUnknown = unknownSince !== null && unknownSince === session;

  /** Reads the session again; whether it was read. */
  const readAdvisor = async (): Promise<boolean> => {
    try {
      const fresh = await repository.getSession(session.sessionId);
      if (!fresh) return false;
      if (mounted.current) {
        setConfirmedAdvisor({ revision: fresh.revision, value: fresh.advisor ?? null });
        setUnknownSince(null);
      }
      return true;
    } catch {
      return false;
    }
  };
  /** After an answer that does not say what the session holds: read it, or call it unknown. */
  const settle = async (known: string) => {
    if (await readAdvisor()) {
      if (mounted.current) setAdvisorProblem(known);
      await router.invalidate();
    } else if (mounted.current) {
      setUnknownSince(session);
      setAdvisorProblem(tc('advisor.unconfirmed'));
    }
  };
  /**
   * Holds the composer while `work` runs. Busy is the one hold: it disables the switch, the model
   * menu, Check again and Send until the answer, so nothing presses twice.
   */
  const holding = async <T>(work: () => Promise<T>): Promise<T> => {
    setBusy(true);
    setAdvisorSaving(true);
    try {
      return await work();
    } finally {
      if (mounted.current) {
        setBusy(false);
        setAdvisorSaving(false);
      }
    }
  };

  const updateAdvisor = (next: SessionAdvisor | null) =>
    holding(async () => {
      setAdvisorProblem(null);
      const result = await repository
        .updateSession(session.sessionId, {
          advisor: next,
          expectedRevision: Math.max(saved.revision, confirmedAdvisor?.revision ?? 0),
        })
        .catch(() => null);
      if (!mounted.current) return false;
      // The REST client answers a dropped connection or a server failure with
      // storage_unavailable: whether the save landed is not known either way.
      if (result === null || (!result.ok && result.error === 'storage_unavailable'))
        await settle(tc('advisor.lost'));
      else if (result.ok) {
        setConfirmedAdvisor({
          revision: result.session.revision,
          value: result.session.advisor ?? null,
        });
        setUnknownSince(null);
        await router.invalidate();
      } else if (result.error === 'revision_conflict') await settle(tc('advisor.conflict'));
      else setAdvisorProblem(tc('advisor.failed', { message: result.message }));
      return result?.ok === true;
    });

  /** Reads the session again while the setting is unknown; whether it is known now. */
  const recheckAdvisor = () =>
    holding(async () => {
      const known = await readAdvisor();
      if (!mounted.current) return known;
      setAdvisorProblem(known ? null : tc('advisor.unconfirmed'));
      if (known) await router.invalidate();
      return known;
    });

  return {
    choice,
    updateChoice: (choice: ModelChoice) => save({ choice }),
    autoStart,
    updateAutoStart: (autoStart: boolean) => save({ autoStart }),
    advisor,
    advisorUnknown,
    advisorSaving,
    // Once something else settles an unknown setting, its "not confirmed" goes with it.
    advisorProblem:
      advisorUnknown || advisorProblem !== tc('advisor.unconfirmed') ? advisorProblem : null,
    updateAdvisor,
    recheckAdvisor,
  };
}
