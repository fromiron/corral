import type { TaskCandidates, UserTaskView } from '@corral/client';
import { failureSentence, useFailureText } from '@corral/react';
import { Button, fontWeights } from '@corral/react/components';
import { Play, Square } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { AddProjectTask } from './AddProjectTask.tsx';
import { DeploymentTasks } from './DeploymentTasks.tsx';

const OUTPUT_LIMIT = 64 * 1024;
const open = (task: UserTaskView) => task.state === 'running' || task.state === 'uncertain';
const HELD_BY_TERMINAL = new Set(['terminalActive', 'terminalUnconfirmed']);

interface TaskRefusal {
  text: string;
  terminal: boolean;
}

export function WorkbenchTasks({ sessionId, projectId }: { sessionId: string; projectId: string }) {
  return (
    <>
      <Tasks key={sessionId} sessionId={sessionId} projectId={projectId} />
      <DeploymentTasks sessionId={sessionId} projectId={projectId} />
    </>
  );
}

function Tasks({ sessionId, projectId }: { sessionId: string; projectId: string }) {
  const t = useTranslations('DevTasks');
  const groupsLabel = useTranslations('Tasks');
  const refusal = useTranslations('Refusal');
  const failureText = useFailureText();
  const refused = useCallback(
    (failure: unknown): TaskRefusal => ({
      text: failureText(failure),
      terminal: HELD_BY_TERMINAL.has(failureSentence(failure)),
    }),
    [failureText],
  );
  const { workspaces, workspaceId, mode } = useServices();
  const [candidates, setCandidates] = useState<TaskCandidates | null>(null);
  const [tasks, setTasks] = useState<UserTaskView[]>([]);
  const [selected, select] = useState('');
  const [output, setOutput] = useState<{ id: string; text: string; offset: number } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<TaskRefusal | null>(null);
  const [revision, setRevision] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const enabled = Boolean(workspaces?.tasks) && mode === 'server';
  useEffect(() => {
    void revision;
    if (!workspaces?.tasks || mode !== 'server') return;
    let live = true;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const value = await workspaces.tasks(sessionId);
        if (!live) return;
        setCandidates(value.candidates);
        setTasks(value.tasks);
        select((current) =>
          value.tasks.some((task) => task.operationId === current)
            ? current
            : (value.tasks.find(open)?.operationId ?? value.tasks[0]?.operationId ?? ''),
        );
      } catch (reason) {
        if (live) setError(refused(reason));
      } finally {
        reading = false;
      }
    };
    void read();
    const interval = setInterval(() => void read(), 3000);
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [workspaces, sessionId, mode, revision, refused]);
  const current = tasks.find((task) => task.operationId === selected);
  const running = current ? open(current) : false;
  useEffect(() => {
    if (!workspaces?.taskOutput || !selected || mode !== 'server') return;
    let live = true;
    let reading = false;
    let offset = 0;
    let text = '';
    const read = async () => {
      if (reading) return;
      reading = true;
      const chunk = await workspaces.taskOutput(sessionId, selected, offset).catch(() => null);
      reading = false;
      if (!live || !chunk) return;
      offset = chunk.nextOffset;
      text = (text + chunk.text).slice(-OUTPUT_LIMIT);
      setOutput({ id: selected, text, offset });
    };
    void read();
    const interval = running ? setInterval(() => void read(), 1500) : undefined;
    return () => {
      live = false;
      clearInterval(interval);
    };
  }, [workspaces, sessionId, selected, running, mode]);
  const start = useCallback(
    async (script: string, projectTaskId?: string) => {
      if (!workspaces || !workspaceId) return;
      setPending(script);
      setError(null);
      try {
        const copy = await workspaces.worktree(sessionId);
        if (!copy || copy.missing) {
          if (alive.current) setError({ text: t('noCopy'), terminal: false });
          return;
        }
        const task = await workspaces.startTask(sessionId, {
          operationId: `task_${crypto.randomUUID().replaceAll('-', '')}`,
          target: {
            hostId: workspaceId,
            projectId,
            bindingId: copy.bindingId,
            sessionId,
            copyGeneration: copy.copyGeneration,
          },
          script,
          ...(projectTaskId ? { projectTaskId } : {}),
        });
        if (!alive.current) return;
        setTasks((items) => [
          task,
          ...items.filter((item) => item.operationId !== task.operationId),
        ]);
        select(task.operationId);
      } catch (reason) {
        if (alive.current) setError(refused(reason));
      } finally {
        if (alive.current) {
          setPending(null);
          setRevision((value) => value + 1);
        }
      }
    },
    [workspaces, workspaceId, projectId, sessionId, t, refused],
  );
  const stop = useCallback(
    async (task: UserTaskView) => {
      if (!workspaces) return;
      setPending(task.script);
      setError(null);
      try {
        const next = await workspaces.stopTask(sessionId, task.operationId);
        if (alive.current)
          setTasks((items) =>
            items.map((item) => (item.operationId === next.operationId ? next : item)),
          );
      } catch (reason) {
        if (alive.current) setError(refused(reason));
      } finally {
        if (alive.current) {
          setPending(null);
          setRevision((value) => value + 1);
        }
      }
    },
    [workspaces, sessionId, refused],
  );
  if (!enabled || !candidates) return null;
  const shown = output?.id === selected ? output.text : '';
  const groups: { label: string; rows: { name: string; command: string; taskId?: string }[] }[] = [
    { label: t('project'), rows: candidates.projectTasks ?? [] },
    { label: t('scripts'), rows: candidates.scripts },
  ].filter((group) => group.rows.length);
  return (
    <section
      aria-label={t('title')}
      data-testid="workbench-tasks"
      className="flex min-w-0 flex-col gap-2 border-b border-border pb-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('title')}
        </h3>
        <AddProjectTask projectId={projectId} onSaved={() => setRevision((n) => n + 1)} />
      </div>
      {groups.length ? (
        groups.map((group) => (
          <Fragment key={group.label}>
            {groups.length > 1 ? (
              <h4 className="text-caption text-muted-foreground">{group.label}</h4>
            ) : null}
            <ul aria-label={group.label} className="max-h-48 space-y-0.5 overflow-y-auto">
              {group.rows.map((script) => {
                const matches = (task: UserTaskView) =>
                  task.script === script.name && task.projectTaskId === script.taskId;
                const live = tasks.find((task) => matches(task) && open(task));
                const last = live ?? tasks.find(matches);
                return (
                  <li
                    key={script.taskId ?? script.name}
                    className="flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5"
                  >
                    <Button
                      variant={last && last.operationId === selected ? 'secondary' : 'ghost'}
                      disabled={!last}
                      aria-pressed={Boolean(last) && last?.operationId === selected}
                      onClick={() => last && select(last.operationId)}
                      title={script.command}
                      className="min-w-0 flex-1 justify-start gap-2 text-left"
                    >
                      <span className="shrink-0 font-mono">{script.name}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {script.command}
                      </span>
                      {last ? (
                        <span
                          className={
                            last.state === 'failed'
                              ? 'shrink-0 text-danger'
                              : 'shrink-0 text-muted-foreground'
                          }
                        >
                          {last.state === 'failed' && typeof last.exitCode === 'number'
                            ? t('failedWithCode', { code: last.exitCode })
                            : t(`state.${last.state}`)}
                        </span>
                      ) : null}
                    </Button>
                    {live ? (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t('stop', { script: script.name })}
                        disabled={pending !== null || live.state !== 'running'}
                        onClick={() => void stop(live)}
                      >
                        <Square />
                      </Button>
                    ) : (
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t('run', { script: script.name })}
                        disabled={pending !== null}
                        onClick={() => void start(script.name, script.taskId)}
                      >
                        <Play />
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </Fragment>
        ))
      ) : (
        <p className="text-caption text-muted-foreground">{groupsLabel('empty')}</p>
      )}
      {current ? (
        <pre
          role="log"
          aria-label={t('output', { script: current.script })}
          className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-sm bg-subtle p-2 text-caption"
        >
          {shown}
        </pre>
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
          <p className="m-0 min-w-0 flex-1 basis-48 text-danger wrap-anywhere">{error.text}</p>
          {error.terminal ? (
            <Button
              variant="tertiary"
              size="compact"
              className="shrink-0"
              render={
                <Link
                  to="/sessions/$sessionId"
                  params={{ sessionId }}
                  search={{ panel: 'terminal' }}
                />
              }
            >
              {refusal('openTerminal')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
