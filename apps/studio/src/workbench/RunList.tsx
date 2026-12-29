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
    <ul
      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
      aria-labelledby="runs-heading"
    >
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
            className="col-span-full grid grid-cols-subgrid items-center border-b border-border-subtle py-2 text-body last:border-b-0"
          >
            <span className="justify-self-start">
              <PresenceBadge presence={presence} target={`run:${run.runId}`} />
            </span>
            <Link
              to="/runs/$runId"
              params={{ runId: run.runId }}
              title={name}
              className="min-w-0 truncate hover:underline"
            >
              {name}
            </Link>
            <time
              dateTime={run.startedAt}
              className="text-caption text-muted-foreground tabular-nums max-sm:col-start-2"
            >
              {format.dateTime(new Date(run.startedAt), {
                dateStyle: 'short',
                timeStyle: 'short',
              })}
            </time>
          </li>
        );
      })}
    </ul>
  );
}
