import { DEFAULT_PROJECT_ID } from '@corral/core';
import { Button, cn, fontWeights, Page } from '@corral/react/components';
import { ArrowDown, CircleAlert, CircleCheck, MessageSquare } from '@corral/react/icons';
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
  const change = useTranslations('BriefChange');
  const weight = { fontVariationSettings: fontWeights.semibold };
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
      <Page title={t('title')} width="narrow">
        <div className="@container/demo mx-auto flex w-full max-w-xl flex-col gap-5 pt-[clamp(0.5rem,9dvh,7rem)]">
          <div className="flex flex-col gap-2">
            <h2 className="m-0 text-title" style={weight}>
              {t('headline')}
            </h2>
            <p className="m-0 text-body text-muted-foreground">{t('example')}</p>
          </div>
          <figure className="m-0 overflow-hidden rounded-xl border border-border">
            <figcaption className="flex items-start gap-3 px-4 py-4 text-body" style={weight}>
              <MessageSquare aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              {t('request')}
            </figcaption>
            <div className="grid grid-cols-2 divide-x divide-border border-t border-border bg-muted/50">
              {(['before', 'after'] as const).map((side) => {
                const Icon = side === 'before' ? CircleAlert : CircleCheck;
                return (
                  <div
                    className="flex min-w-0 flex-col items-start gap-2 p-3 @min-[26rem]/demo:p-5"
                    key={side}
                  >
                    <span className="text-caption text-muted-foreground">{change(side)}</span>
                    <span className="text-body wrap-anywhere" style={weight}>
                      {t(`${side}State`)}
                    </span>
                    <ArrowDown aria-hidden className="size-3.5 text-muted-foreground" />
                    <span
                      className={cn(
                        'flex items-center gap-1.5 text-body wrap-anywhere',
                        side === 'before' ? 'text-destructive' : 'text-success',
                      )}
                    >
                      <Icon aria-hidden className="size-4 shrink-0" />
                      {t(`${side}Result`)}
                    </span>
                  </div>
                );
              })}
            </div>
          </figure>
          <div className="flex flex-wrap gap-2 @max-[22rem]/demo:flex-col">
            {mode === 'browser' ? <DemoBrief disabled={pending} /> : null}
            <Button
              variant="secondary"
              disabled={pending || mode !== 'browser' || !workspaces}
              onClick={() => void start()}
              className={touchTarget}
            >
              {t('start')}
            </Button>
          </div>
          <p className="m-0 text-caption text-muted-foreground">{t('simulation')}</p>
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
