import type { WorkSession } from '@corral/core';
import { Button } from '@corral/react/components';
import { useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { newCommandId } from '../../sessionActions.ts';
import { sessionRunMode } from '../autoChoice.ts';
import { useModelProfiles } from '../useModels.ts';
import { PlanOptionsPanel, type PlanState } from './PlanOptionsPanel.tsx';

const MOCK_MODELS = ['model-a', 'model-b'].map((id) => ({ id, name: id, description: '' }));

export function SessionPlanPanel({ session }: { session: WorkSession }) {
  const t = useTranslations('PlanPanel');
  const services = useServices();
  const profiles = useModelProfiles();
  const mode = sessionRunMode(services.mode, services.live);
  const models =
    mode === 'mock'
      ? MOCK_MODELS
      : (profiles ?? []).map((profile) => ({
          id: profile.profileId,
          name: profile.label,
          description: '',
        }));
  const source = useMemo(
    () => ({
      corralId: `plan_${session.sessionId}`,
      name: session.title,
      brief: session.objective || session.title,
      criteria: (session.criteria ?? []).map((text, index) => ({
        itemId: `item_${index + 1}`,
        text,
      })),
    }),
    [session.sessionId, session.title, session.objective, session.criteria],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const launch = async (plan: PlanState) => {
    const compiled = plan.compiled;
    if (!plan.launchable || !compiled || busy) return;
    setBusy(true);
    setError('');
    setDone(false);
    try {
      const id = `plan_${newCommandId()}`;
      const saved = await services.repository.save({
        definition: { ...compiled.draft.definition, id },
        expectedDefinitionRevision: null,
        createId: id,
        projectId: session.projectId,
      });
      if (!saved.ok) {
        setError(saved.message);
        return;
      }
      const current = await services.repository.getSession(session.sessionId);
      const updated = await services.repository.updateSession(session.sessionId, {
        corralId: saved.record.corralId,
        criteria: compiled.selectedCriteria.map((criterion) => criterion.text),
        expectedRevision: current?.revision ?? session.revision,
      });
      if (!updated.ok) setError(updated.message);
      else setDone(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-4 p-3">
      <PlanOptionsPanel source={source} models={models} disabled={busy}>
        {(plan) => (
          <div className="flex flex-col items-start gap-2">
            <Button disabled={!plan.launchable || busy} onClick={() => void launch(plan)}>
              {t('launch')}
            </Button>
            {done ? (
              <p role="status" className="text-caption text-muted-foreground">
                {t('launched')}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="text-danger wrap-anywhere">
                {error}
              </p>
            ) : null}
          </div>
        )}
      </PlanOptionsPanel>
    </div>
  );
}
