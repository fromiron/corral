import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { roleName, useAgentName } from '../run/advisor.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { RunSessionStore } from '../run/session.ts';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './index.ts';
import { StatusBadge } from './StatusBadge.tsx';

/**
 * Every Task of the run: one owner role each, its attempts, who started it,
 * and the versions it submitted. Submitted versions are what moves on; drafts are not listed.
 */
export function TaskBoard({
  session,
  onOpenArtifact,
}: {
  session: RunSessionStore;
  onOpenArtifact: (artifactVersionId: string) => void;
}) {
  const t = useTranslations('Tasks');
  const advisorWord = useTranslations('Advice')('advisor');
  const projection = useRunDisplay(session, (s) => s.projection);
  const definition = useStore(session, (s) => s.definition);
  const labelOf = useAgentName(definition);
  if (!projection) return null;
  const roleOf = (roleId: string) => roleName(definition, roleId, advisorWord);
  const executionOfTask = (taskId: string) =>
    Object.values(projection.executions).find((e) => e.taskId === taskId);
  const tasks = Object.values(projection.tasks);

  return (
    <Card role="region" aria-labelledby="tasks-heading">
      <CardHeader>
        <h3 id="tasks-heading">
          <CardTitle>{t('heading')}</CardTitle>
        </h3>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {tasks.length === 0 ? (
          <p className="text-muted-foreground">{t('empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('task')}</TableHead>
                <TableHead>{t('owner')}</TableHead>
                <TableHead>{t('startedBy')}</TableHead>
                <TableHead>{t('status')}</TableHead>
                <TableHead>{t('submitted')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task, index) => {
                const execution = executionOfTask(task.taskId);
                const parent = execution?.parentExecutionId
                  ? projection.executions[execution.parentExecutionId]
                  : undefined;
                return (
                  <TableRow
                    key={task.taskId}
                    index={index}
                    className="align-top"
                    data-testid={`task-${task.taskId}`}
                  >
                    <TableCell>
                      {labelOf(task.nodeId)}
                      {execution?.item ? (
                        <span className="block text-muted-foreground">
                          {t('item', execution.item)}
                        </span>
                      ) : null}
                      <span className="block font-mono text-muted-foreground">{task.taskId}</span>
                    </TableCell>
                    <TableCell>
                      {roleOf(task.roleId)}
                      {task.attemptCount > 1 ? (
                        <span className="block text-muted-foreground">
                          {t('attempts', { count: task.attemptCount })}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {parent ? (
                        <a href={`#execution-${parent.executionId}`} className="underline">
                          {labelOf(parent.nodeId)}
                        </a>
                      ) : (
                        <span className="text-muted-foreground">{t('graph')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={task.status} />
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {task.submittedArtifactVersionIds.map((id) => (
                          <Button
                            key={id}
                            type="button"
                            variant="ghost"
                            onClick={() => onOpenArtifact(id)}
                            className="font-mono"
                          >
                            {id}
                          </Button>
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
