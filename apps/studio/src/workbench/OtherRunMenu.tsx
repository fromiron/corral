import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuTrigger,
} from '@corral/react/components';
import { type ReactElement, type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type StudioServices, useServices } from '../services.tsx';
import { runIdentity, summary } from './runIdentity.ts';

export interface OtherRun {
  runId: string;
  startedAt: string;
  number: number | null;
  name: string | null;
}

export interface OtherRunGroup {
  sessionId: string;
  title: string | null;
  runs: OtherRun[];
}

export async function otherRuns(
  { transport, repository }: Pick<StudioServices, 'transport' | 'repository'>,
  sessionId: string,
  runId: string,
): Promise<OtherRunGroup[]> {
  const [all, session] = await Promise.all([
    transport.listRuns(),
    repository.getSession(sessionId),
  ]);
  if (!session) return [];
  const sessions = (await repository.listSessions(session.projectId)).filter(
    (item) => !item.archivedAt || item.sessionId === sessionId,
  );
  const newest = (group: OtherRunGroup) => group.runs[0]?.startedAt ?? '';
  return sessions
    .map((item) => ({
      sessionId: item.sessionId,
      title: summary(item.title),
      runs: all
        .filter(
          (run) =>
            run.sessionId === item.sessionId &&
            run.runId !== runId &&
            TERMINAL_RUN_STATUSES.has(run.status),
        )
        .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
        .map((run) => {
          const { number, name } = runIdentity(run, all, sessions);
          return { runId: run.runId, startedAt: run.startedAt, number, name };
        }),
    }))
    .filter((group) => group.runs.length > 0)
    .toSorted(
      (a, b) =>
        Number(b.sessionId === sessionId) - Number(a.sessionId === sessionId) ||
        newest(b).localeCompare(newest(a)),
    );
}

export function useRunName() {
  const t = useTranslations('Sessions');
  const tc = useTranslations('Compare');
  return (run: Pick<OtherRun, 'number' | 'name'>) =>
    [run.number ? t('runNumber', { number: run.number }) : null, run.name]
      .filter(Boolean)
      .join(' · ') || tc('unnamedRun');
}

export function OtherRunMenu({
  sessionId,
  runId,
  onChoose,
  trigger,
  children,
  align = 'end',
}: {
  sessionId: string;
  runId: string;
  onChoose: (otherRunId: string) => void;
  trigger: ReactElement;
  children: ReactNode;
  align?: 'start' | 'end';
}) {
  const tf = useTranslations('Files');
  const tw = useTranslations('Workspace');
  const tm = useTranslations('MeetingsHandoff');
  const services = useServices();
  const runName = useRunName();
  const key = `${sessionId}\n${runId}`;
  const [read, setRead] = useState<{ key: string; groups: OtherRunGroup[] | 'failed' } | null>(
    null,
  );
  const groups = read?.key === key ? read.groups : null;
  const load = () => {
    void otherRuns(services, sessionId, runId).then(
      (found) => setRead({ key, groups: found }),
      () => setRead({ key, groups: 'failed' }),
    );
  };
  return (
    <Menu
      onOpenChange={(open) => {
        if (open) load();
      }}
    >
      <MenuTrigger render={trigger}>{children}</MenuTrigger>
      <MenuPopup align={align} className="max-h-80 max-w-80 min-w-56 overflow-auto">
        {groups === null ? (
          <MenuItem disabled>{tf('folderLoading')}</MenuItem>
        ) : groups === 'failed' ? (
          <MenuItem closeOnClick={false} onClick={load}>
            {tf('retry')}
          </MenuItem>
        ) : groups.length === 0 ? (
          <MenuItem disabled>{tw('runsEmpty')}</MenuItem>
        ) : (
          groups.map((group) => (
            <MenuGroup key={group.sessionId}>
              <MenuGroupLabel>{group.title ?? tm('untitledSession')}</MenuGroupLabel>
              {group.runs.map((run) => (
                <MenuItem key={run.runId} onClick={() => onChoose(run.runId)}>
                  {runName(run)}
                </MenuItem>
              ))}
            </MenuGroup>
          ))
        )}
      </MenuPopup>
    </Menu>
  );
}
