import type { PlaybookFile, PlaybookPreference } from '@corral/contracts';
import { Button, fontWeights, Input } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { prepareSessionScreen } from '../../sessionPageEntry.ts';
import {
  BookOrigin,
  PlaybookIssues,
  ReviewBook,
  usePlaybooks,
} from '../../workbench/PlaybookCatalog.tsx';
import { usePlaybookEditor } from '../../workbench/PlaybookEditor.tsx';
import { bookKey, preferenceOf, usePlaybookText } from '../../workbench/playbook.ts';
import { initializeComposerDraft } from '../../workbench/sessionDraft.ts';
import { useModelProfiles } from '../../workbench/useModels.ts';
import { PlaybookHistory } from './PlaybookHistory.tsx';

export function LibraryPlaybooks({
  projectId,
  disabled,
  demo = false,
}: {
  demo?: boolean;
  projectId: string;
  disabled: boolean;
}) {
  const { repository, transport, workspaces, mode } = useServices();
  const td = useTranslations('Demo');
  const navigate = useNavigate();
  const t = useTranslations('Playbooks');
  const ts = useTranslations('Sessions');
  const { title, summary, builtinChoices } = usePlaybookText();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<string | null>(null);
  const [review, setReview] = useState<PlaybookFile | null>(null);
  const [query, search] = useState('');
  const profiles = useModelProfiles();
  const library = usePlaybooks(transport, projectId);
  const editor = usePlaybookEditor({
    projectId,
    context: { profiles },
    onApply: (choice) => void start(choice),
    refresh: library.refresh,
  });
  const rows = [
    ...builtinChoices.map((book) => ({ book, file: undefined })),
    ...(library.catalog?.files ?? []).map((file) => ({ book: file.snapshot, file })),
  ].filter(({ book }) =>
    [title(book), summary(book)].some((text) =>
      text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    ),
  );
  const start = async (book: PlaybookPreference) => {
    if (disabled || pending) return;
    setPending(book.kind === 'saved' ? book.ref.id : book.content.id);
    setError(null);
    try {
      prepareSessionScreen();
      const result = await repository.createSession({
        projectId,
        title: ts('new'),
        autoTitle: true,
      });
      if (!result.ok) throw new Error(result.message);
      const { sessionId } = result.session;
      projectsChanged();
      const example =
        demo &&
        mode === 'browser' &&
        book.kind === 'saved' &&
        book.ref.scope === 'builtin' &&
        book.ref.id === 'fix-bug'
          ? builtinChoices.find((item) => item.id === book.ref.id)
          : undefined;
      if (example && workspaces) {
        await workspaces.bind(projectId, 'demo://example-repo');
        await workspaces.createWorktree(sessionId);
      }
      const stored = initializeComposerDraft(sessionId, {
        playbook: example
          ? {
              kind: 'draft',
              content: {
                ...example.content,
                name: title(example),
                checkIds: ['demo-login'],
                maxContinuations: 1,
              },
            }
          : book,
        text: example ? td('request') : '',
        intent: null,
        target: null,
        targetLabel: null,
        references: [],
      });
      if (!stored) {
        setError(t('storage'));
        return;
      }
      await navigate({ to: '/sessions/$sessionId', params: { sessionId } });
    } catch (failure) {
      setError(
        ts('failed', { message: failure instanceof Error ? failure.message : String(failure) }),
      );
    } finally {
      setPending(null);
    }
  };
  return (
    <section>
      {!demo ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 min-w-48 flex-1 text-body text-muted-foreground">{t('libraryHint')}</p>
          {transport?.savePlaybook ? (
            <Button
              variant="primary"
              disabled={disabled || !!pending}
              onClick={() => editor.open()}
            >
              {t('create')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {query || library.catalog?.files.length ? (
        <Input
          aria-label={t('search')}
          placeholder={t('search')}
          value={query}
          onChange={(e) => search(e.currentTarget.value)}
        />
      ) : null}
      {library.loading && transport?.playbookCatalog ? (
        <span role="status">{t('loadingLibrary')}</span>
      ) : null}
      <PlaybookIssues {...library} />
      {!rows.length ? <p>{t('noResults')}</p> : null}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {rows.map(({ book, file }) => {
          const key = bookKey(book);
          return (
            <li key={key} className="min-w-0 py-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-48 flex-1">
                  <h3
                    className="m-0 break-words text-body"
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {title(book)}
                  </h3>
                  {file ? <BookOrigin file={file} /> : null}
                  <p className="mb-0 mt-1 line-clamp-3 break-words text-body text-muted-foreground">
                    {summary(book)}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {!file || file.trusted ? (
                    <Button
                      variant={demo && book.id === 'fix-bug' ? 'primary' : 'secondary'}
                      disabled={disabled || !!pending}
                      aria-label={t('useNamed', { name: title(book) })}
                      onClick={() => void start(preferenceOf(book))}
                    >
                      {t('use')}
                    </Button>
                  ) : null}
                  {file?.target.scope === 'repository' ? (
                    <Button
                      variant={file.trusted ? 'tertiary' : 'secondary'}
                      disabled={disabled}
                      onClick={() => setReview(file)}
                    >
                      {file.trusted ? t('reviewed') : t('reviewBook', { name: title(book) })}
                    </Button>
                  ) : null}
                  {transport?.savePlaybook && (!file || file.trusted) ? (
                    <Button
                      variant="tertiary"
                      disabled={disabled || !!pending}
                      aria-label={t('editNamed', { name: title(book) })}
                      onClick={() => editor.open({ book })}
                    >
                      {t(file ? 'edit' : 'saveCopy')}
                    </Button>
                  ) : null}
                  {transport && !demo ? (
                    <Button
                      variant="tertiary"
                      aria-expanded={show === key}
                      onClick={() => setShow(show === key ? null : key)}
                    >
                      {t('usage')}
                    </Button>
                  ) : null}
                </div>
              </div>
              {show === key ? (
                <PlaybookHistory projectId={projectId} book={book} file={file} />
              ) : null}
            </li>
          );
        })}
      </ul>
      {editor.dialog}
      {review ? (
        <ReviewBook
          file={review}
          projectId={projectId}
          refresh={library.refresh}
          onClose={() => setReview(null)}
        />
      ) : null}
      {disabled ? <p role="status">{t('archived')}</p> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
