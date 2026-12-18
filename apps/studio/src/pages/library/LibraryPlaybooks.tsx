import type { PlaybookSnapshot } from '@corral/contracts';
import { Button } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../../projects.ts';
import { useServices } from '../../services.tsx';
import { prepareSessionScreen } from '../../sessionPageEntry.ts';
import { builtinChoices, selectionOf, usePlaybookText } from '../../workbench/playbook.ts';
import { initializeComposerDraft } from '../../workbench/sessionDraft.ts';

export function LibraryPlaybooks({
  projectId,
  disabled,
}: {
  projectId: string;
  disabled: boolean;
}) {
  const { repository } = useServices();
  const navigate = useNavigate();
  const t = useTranslations('Playbooks');
  const ts = useTranslations('Sessions');
  const { title, summary } = usePlaybookText();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (book: PlaybookSnapshot) => {
    if (disabled || pending) return;
    setPending(book.id);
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
      const stored = initializeComposerDraft(sessionId, {
        playbook: selectionOf(book),
        text: '',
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
      <p className="mb-3 text-body text-muted-foreground">{t('libraryHint')}</p>
      <ul className="m-0 list-none divide-y divide-border p-0">
        {builtinChoices.map((book) => (
          <li key={book.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
            <div className="min-w-48 flex-1">
              <h3 className="m-0 text-body font-semibold">{title(book)}</h3>
              <p className="mb-0 mt-1 text-body text-muted-foreground">{summary(book)}</p>
            </div>
            <Button
              variant="secondary"
              disabled={disabled || !!pending}
              aria-label={t('useNamed', { name: title(book) })}
              onClick={() => void start(book)}
            >
              {t('use')}
            </Button>
          </li>
        ))}
      </ul>
      {disabled ? <p role="status">{t('archived')}</p> : null}
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
