import { DEFAULT_PROJECT_ID } from '@corral/core';
import { Button, Page } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { prepareSessionScreen } from '../sessionPageEntry.ts';
import { touchTarget } from '../workbench/CheckPreparation.tsx';
import { DemoBrief } from './DemoBrief.tsx';
import { EXAMPLE_FOLDER_PATH } from './examples.ts';

export function DemoPage() {
  const t = useTranslations('Demo');
  const { mode, repository, workspaces, transport } = useServices();
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (pending || mode !== 'browser' || !workspaces) return;
    setPending(true);
    setError(null);
    try {
      prepareSessionScreen();
      const projectId = DEFAULT_PROJECT_ID;
      const text = t('request');
      const created = await repository.createSession({ projectId, title: text, autoTitle: true });
      if (!created.ok) throw new Error(created.message);
      const { sessionId } = created.session;
      await workspaces.bind(projectId, EXAMPLE_FOLDER_PATH);
      await workspaces.createWorktree(sessionId);
      const commandId = newCommandId();
      const { runId, receipt } = await transport.startRun({
        schemaVersion: '0.1',
        mode: 'mock',
        choice: { modelProfile: 'model-a' },
        sessionId,
        commandId,
        brief: text,
        checkIds: ['demo-login'],
        maxContinuations: 1,
      });
      const entry = await repository.addSessionEntry(sessionId, {
        intent: 'next',
        text,
        state: runId ? 'started' : 'refused',
        commandId,
        runId,
        detail: receipt.error?.message ?? null,
        refusal: receipt.error ?? null,
      });
      if (!entry.ok) throw new Error(entry.message);
      projectsChanged();
      await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPending(false);
    }
  };
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Page title={t('title')}>
        <div className="flex max-w-prose flex-col items-start gap-4">
          <p className="text-body text-muted-foreground">{t('simulation')}</p>
          <p className="text-body">{t('example')}</p>
          <blockquote className="border-l-2 pl-4 text-body">{t('request')}</blockquote>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={pending || mode !== 'browser' || !workspaces}
              onClick={() => void start()}
              className={touchTarget}
            >
              {t('start')}
            </Button>
            {mode === 'browser' ? <DemoBrief disabled={pending} /> : null}
          </div>
          {error ? (
            <p role="alert" className="text-body text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </Page>
    </main>
  );
}
