import { DEFAULT_PROJECT_ID, type ProjectSummary } from '@corral/core';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  InputField,
  InputGroup,
  Page,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tooltip,
} from '@corral/react/components';
import { Link, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { createDemoExamples } from '../../demo/examples.ts';
import { desktop } from '../../desktop.tsx';
import { projectName, projectOfRun, projectsChanged, useCurrentProject } from '../../projects.ts';
import { projectsRoute } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { ABOVE_CHOSEN_TABLE_ROW, CHOSEN_TABLE_ROW } from '../../workbench/chosenRow.ts';
import { useFolderRefusal } from '../../workbench/folderRefusal.ts';
import { type GitCloneDraft, GitCloneFolder } from '../../workbench/GitCloneFolder.tsx';
import { rowFocus } from '../../workbench/rowFocus.ts';
import { useSessionAge } from '../../workbench/useSessionAge.ts';

const NO_CLONE: GitCloneDraft = { source: '', destination: '' };

/**
 * /projects: every project, listed first, and archived ones on request. A new project is made in
 * a dialog opened from the page's one primary action (docs/specs/workbench.md).
 */
export function ProjectsPage() {
  const t = useTranslations('Projects');
  const shell = useTranslations('Shell');
  // The studio's one relative time: "Just now" under a minute, as every other list says.
  const ago = useSessionAge();
  const { projects, runs } = projectsRoute.useLoaderData();
  const { repository, workspaces, mode } = useServices();
  const router = useRouter();
  const navigate = useNavigate();
  const current = useCurrentProject();
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  // The new project's fields live with the page, so a dialog closed by accident keeps them.
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [folder, setFolder] = useState('');
  const [clone, setClone] = useState<GitCloneDraft>(NO_CLONE);
  const [createError, setCreateError] = useState<string | null>(null);
  const [made, setMade] = useState<{ projectId: string; refusal: string | null } | null>(null);
  const dialogTitle = t(made ? 'createdWithoutFolder' : 'new');
  const folderRefusal = useFolderRefusal();
  const chooseFolder = (value: string) => {
    setFolder(value);
    setMade((current) => current && { ...current, refusal: null });
  };
  const trigger = useRef<HTMLButtonElement>(null);
  const nameField = useRef<HTMLDivElement>(null);
  const folderField = useRef<HTMLDivElement>(null);
  // New project in the sidebar's Corral menu opens here with the dialog ready to type a name.
  const hash = useRouterState({ select: (state) => state.location.hash });
  useEffect(() => {
    if (hash === 'new-project') setCreating(true);
  }, [hash]);
  const close = () => {
    setCreating(false);
    // The menu's link opens the dialog again only if the address changes back to it.
    if (hash === 'new-project') void navigate({ to: '/projects', hash: '', replace: true });
  };
  const archivedCount = projects.filter((p) => p.archivedAt).length;
  const shown = projects.filter((p) => showArchived || !p.archivedAt);
  const chosenIndex = shown.findIndex((p) => p.projectId === current);

  const finish = async (projectId: string) => {
    setName('');
    setDescription('');
    setFolder('');
    setClone(NO_CLONE);
    setMade(null);
    setCreating(false);
    await navigate({ to: '/projects/$projectId', params: { projectId } });
  };
  const link = async (projectId: string) => {
    if (!workspaces || !folder.trim()) return finish(projectId);
    try {
      await workspaces.bind(projectId, folder.trim());
    } catch (failure) {
      setMade({ projectId, refusal: folderRefusal(failure) });
      folderField.current?.querySelector('input')?.focus();
      return;
    }
    await finish(projectId);
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    setCreateError(null);
    if (made) return link(made.projectId);
    const result = await repository.createProject({ name, description });
    if (!result.ok) return setCreateError(t('failed', { message: result.message }));
    projectsChanged();
    await link(result.project.projectId);
  };
  const leave = () => {
    if (made) {
      setName('');
      setDescription('');
      setFolder('');
      setClone(NO_CLONE);
      setMade(null);
      void router.invalidate();
    }
    close();
  };
  const setArchived = async (project: ProjectSummary, archived: boolean) => {
    const result = await repository.updateProject(project.projectId, {
      archived,
      expectedRevision: project.revision,
    });
    if (!result.ok) return setError(t('failed', { message: result.message }));
    projectsChanged();
    await router.invalidate();
  };
  const makeExamples = async () => {
    const first = await createDemoExamples(repository, workspaces, {
      projects: [t('exampleProject1'), t('exampleProject2')],
      sessions: [
        t('exampleSession1'),
        t('exampleSession2'),
        t('exampleSession3'),
        t('exampleSession4'),
        t('exampleSession5'),
        t('exampleSession6'),
      ],
    });
    projectsChanged();
    if (first) await navigate({ to: '/projects/$projectId', params: { projectId: first } });
  };

  return (
    <main className="flex h-full min-h-0 flex-col">
      <Page
        title={shell('allProjects')}
        toolbar={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button ref={trigger} size="compact" onClick={() => setCreating(true)}>
              {t('new')}
            </Button>
            {mode === 'browser' ? (
              <Tooltip content={t('examplesHint')} className="max-w-xs">
                <Button
                  variant="tertiary"
                  size="compact"
                  aria-description={t('examplesHint')}
                  onClick={() => void makeExamples()}
                >
                  {t('examples')}
                </Button>
              </Tooltip>
            ) : null}
          </div>
        }
      >
        {error ? (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        ) : null}
        {/* The default project is always listed, so the table is never empty. */}
        <div className="min-w-0 overflow-x-auto">
          <Table aria-label={t('heading')}>
            <TableHeader>
              <TableRow className={chosenIndex === 0 ? ABOVE_CHOSEN_TABLE_ROW : undefined}>
                <TableHead>{t('column.name')}</TableHead>
                <TableHead className="max-md:hidden">{t('column.contents')}</TableHead>
                <TableHead>{t('column.active')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('column.actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((project, index) => {
                const label = projectName(project, t('defaultName'));
                const own = runs.filter((r) => projectOfRun(r) === project.projectId);
                const active = own.reduce(
                  (latest, { startedAt }) => (startedAt > latest ? startedAt : latest),
                  project.updatedAt,
                );
                const chosen = index === chosenIndex;
                return (
                  <TableRow
                    key={project.projectId}
                    index={index}
                    data-project-row={project.projectId}
                    className={
                      chosen
                        ? CHOSEN_TABLE_ROW
                        : index === chosenIndex - 1
                          ? ABOVE_CHOSEN_TABLE_ROW
                          : undefined
                    }
                  >
                    <TableCell className="w-1/2 max-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.projectId }}
                          aria-current={chosen ? 'true' : undefined}
                          className="min-w-0 truncate rounded-sm text-foreground hover:underline"
                        >
                          {label}
                        </Link>
                        {project.archivedAt ? (
                          <Badge variant="dot" size="compact" color="gray">
                            {t('archived')}
                          </Badge>
                        ) : null}
                      </div>
                      {project.description ? (
                        <p className="m-0 truncate text-caption text-muted-foreground">
                          {project.description}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="max-md:hidden">
                      {t('runCount', { count: own.length })}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{ago(active)}</TableCell>
                    {/* Without the cell's own padding the archive button fits the height a text
                        row already has, so a row with it and the default project's row without
                        it are one height. */}
                    <TableCell className="py-0 text-right">
                      {project.projectId === DEFAULT_PROJECT_ID ? null : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="compact"
                          aria-label={`${project.archivedAt ? t('restore') : t('archive')}: ${label}`}
                          onClick={(event) => {
                            const keepFocus = rowFocus(event.currentTarget, 'data-project-row');
                            void setArchived(project, !project.archivedAt).then(keepFocus);
                          }}
                        >
                          {project.archivedAt ? t('restore') : t('archive')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {archivedCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="compact"
            aria-pressed={showArchived}
            onClick={() => setShowArchived(!showArchived)}
            className="justify-self-start"
          >
            {showArchived ? t('hideArchived') : t('showArchived', { count: archivedCount })}
          </Button>
        ) : null}
      </Page>
      <Dialog open={creating} onOpenChange={(open) => (open ? setCreating(true) : leave())}>
        <DialogContent
          className="w-[min(95vw,560px)]"
          initialFocus={() => nameField.current?.querySelector('input') ?? true}
          finalFocus={trigger}
        >
          <form id="new-project" onSubmit={create} aria-label={dialogTitle}>
            <DialogHeader aria-live="polite" aria-atomic="true">
              <DialogTitle>{dialogTitle}</DialogTitle>
              {made ? <DialogDescription>{t('keptOnClose')}</DialogDescription> : null}
            </DialogHeader>
            <DialogPanel>
              <div className="flex flex-col gap-3">
                <InputGroup className="w-full">
                  <InputField
                    ref={nameField}
                    index={0}
                    label={t('nameLabel')}
                    value={name}
                    onChange={setName}
                    maxLength={80}
                    required
                    disabled={Boolean(made)}
                  />
                  <InputField
                    index={1}
                    label={t('descriptionLabel')}
                    value={description}
                    onChange={setDescription}
                    maxLength={500}
                    disabled={Boolean(made)}
                  />
                  {workspaces && mode === 'server' && !desktop ? (
                    <InputField
                      ref={folderField}
                      index={2}
                      label={t('folderOptional')}
                      value={folder}
                      onChange={chooseFolder}
                      spellCheck={false}
                      error={made?.refusal ?? undefined}
                    />
                  ) : null}
                </InputGroup>
                {workspaces && !(mode === 'server' && !desktop) ? (
                  <div className="flex flex-col gap-1 text-caption">
                    <span id="folder-label">{t('folderOptional')}</span>
                    <div className="flex min-w-0 items-center gap-2 text-body">
                      <output
                        className="min-w-0 flex-1 truncate text-muted-foreground"
                        title={mode === 'browser' ? undefined : folder || undefined}
                        aria-labelledby="folder-label"
                      >
                        {folder
                          ? mode === 'browser'
                            ? t('exampleFolder')
                            : folder
                          : t('noFolder')}
                      </output>
                      {mode === 'browser' && folder ? null : (
                        <Button
                          type="button"
                          variant="tertiary"
                          onClick={() => {
                            if (desktop) {
                              void desktop.pickFolder().then((chosen) => {
                                if (chosen) chooseFolder(chosen);
                              });
                              return;
                            }
                            chooseFolder('demo://example-repo');
                          }}
                        >
                          {mode === 'browser' ? t('linkExample') : t('chooseFolder')}
                        </Button>
                      )}
                      {folder ? (
                        <Button type="button" variant="ghost" onClick={() => chooseFolder('')}>
                          {t('clearFolder')}
                        </Button>
                      ) : null}
                    </div>
                    {made?.refusal ? (
                      <p role="alert" className="m-0 text-destructive">
                        {made.refusal}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {mode === 'server' && workspaces ? (
                  <GitCloneFolder onSelect={chooseFolder} draft={clone} onDraftChange={setClone} />
                ) : null}
                {createError ? (
                  <p role="alert" className="text-body text-destructive">
                    {createError}
                  </p>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              {made ? (
                <>
                  <Button
                    type="button"
                    variant="tertiary"
                    onClick={() => void finish(made.projectId)}
                  >
                    {t('openWithoutFolder')}
                  </Button>
                  <Button type="submit" disabled={!folder.trim()}>
                    {t('linkAgain')}
                  </Button>
                </>
              ) : (
                <>
                  <Button type="button" variant="tertiary" onClick={close}>
                    {t('cancel')}
                  </Button>
                  <Button type="submit">{t('create')}</Button>
                </>
              )}
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </main>
  );
}
