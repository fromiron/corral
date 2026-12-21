import type { RunSummary, WorkSession } from '@corral/core';

import { PresenceBadge } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import {
  loadRunIdentities,
  type RunIdentity,
  runIdentity,
  runIdentityText,
} from './runIdentity.ts';
import { listedRunPresence } from './sessionList.ts';

/** Mounted only while the project's Runs tab is open. */
export function RunList({ runs, sessions }: { runs: RunSummary[]; sessions: WorkSession[] }) {
  const t = useTranslations('RunIdentity');
  const format = useFormatter();
  const { transport } = useServices();
  const [identities, setIdentities] = useState<Record<string, RunIdentity>>({});
  useEffect(() => {
    let current = true;
    void loadRunIdentities(runs, runs, sessions, (id) => transport.getRunSnapshot(id), true).then(
      (next) => {
        if (current) setIdentities(next);
      },
    );
    return () => {
      current = false;
    };
  }, [runs, sessions, transport]);
  return (
    <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3" aria-labelledby="runs-heading">
      {runs.map((run) => {
        const name = runIdentityText(
          identities[run.runId] ?? runIdentity(run, runs, sessions, null, true),
          t('unnamed'),
          () => '',
        );
        const presence = listedRunPresence(run);
        return (
          <li
            key={run.runId}
            className="col-span-2 grid grid-cols-subgrid items-start border-b border-border/50 py-2 text-body last:border-b-0"
          >
            <span className="justify-self-start">
              <PresenceBadge presence={presence} target={`run:${run.runId}`} />
            </span>
            <div className="min-w-0">
              <Link
                to="/runs/$runId"
                params={{ runId: run.runId }}
                className="break-words hover:underline"
              >
                {name}
              </Link>
              <time dateTime={run.startedAt} className="block text-caption text-muted-foreground">
                {format.dateTime(new Date(run.startedAt), {
                  dateStyle: 'short',
                  timeStyle: 'medium',
                })}
              </time>
              <details className="text-caption text-muted-foreground">
                <summary>{t('details')}</summary>
                <code className="select-text break-all">{run.runId}</code>
              </details>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
