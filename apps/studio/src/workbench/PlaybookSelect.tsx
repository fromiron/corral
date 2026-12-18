import type { WorkOptions } from '@corral/contracts';
import { Select } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { PlaybookIssues, useBookVersion, usePlaybooks } from './PlaybookCatalog.tsx';
import { PlaybookConditions } from './PlaybookConditions.tsx';
import { bookKey, preferenceOf, readableBook, usePlaybookText } from './playbook.ts';
import type { ProfileInfo } from './useModels.ts';

type Choice = Pick<WorkOptions, 'playbook' | 'reviewer'>;

export function usePlaybookSelect({
  projectId,
  sessionId,
  initial,
  profiles,
  active,
  disabled,
  freshCopy,
}: {
  projectId: string;
  sessionId: string | undefined;
  initial: Choice | undefined;
  profiles: ProfileInfo[] | null;
  active: boolean;
  disabled: boolean;
  freshCopy?: boolean;
}) {
  const { transport } = useServices();
  const t = useTranslations('Playbooks');
  const [execution, choose] = useState<Choice>(() =>
    initial?.playbook
      ? { playbook: initial.playbook, ...(initial.reviewer ? { reviewer: initial.reviewer } : {}) }
      : {},
  );
  const library = usePlaybooks(transport, projectId, sessionId, active);
  const { catalog } = library;
  const { title, summary, builtinChoices } = usePlaybookText(catalog);
  const { snapshot: book, loading } = useBookVersion(
    transport,
    projectId,
    sessionId,
    execution.playbook,
    library,
  );
  const available = [
    ...builtinChoices,
    ...(catalog?.files
      .filter((file) => readableBook(file) && (!freshCopy || file.snapshot.scope !== 'repository'))
      .map((file) => file.snapshot) ?? []),
  ];
  const key = book && bookKey(book);
  if (
    book &&
    !available.some((item) => bookKey(item) === key) &&
    (book.scope === 'draft' ||
      (book.scope !== 'repository' &&
        !catalog?.files.some((file) => bookKey(file.snapshot) === key)))
  )
    available.push(book);
  const unavailable =
    !!execution.playbook && (!book || !available.some((item) => bookKey(item) === key));
  const control = (
    <div className="flex min-w-0 flex-col gap-1">
      <span>{t('title')}</span>
      <Select
        label={t('title')}
        value={unavailable ? 'missing' : (key ?? 'none')}
        disabled={disabled}
        onValueChange={(value) => {
          const chosen = available.find((item) => bookKey(item) === value);
          if (!chosen) {
            choose({});
            return;
          }
          const { reviewer, ...playbook } = preferenceOf(chosen);
          choose({ playbook, ...(reviewer ? { reviewer } : {}) });
        }}
        options={[
          { value: 'none', label: t('none') },
          ...(unavailable
            ? [
                {
                  value: 'missing',
                  label: t(loading ? 'loadingLibrary' : 'unavailable'),
                  disabled: true,
                },
              ]
            : []),
          ...available.map((item) => ({
            value: bookKey(item),
            label: `${title(item)} · ${t(`origin.${item.scope}`)} · ${item.hash.slice(0, 8)}`,
          })),
        ]}
      />
      <PlaybookIssues catalog={catalog} failed={library.failed} refresh={library.refresh} />
      {book && !unavailable ? (
        <>
          <p className="line-clamp-3 text-caption text-muted-foreground wrap-anywhere">
            {summary(book)}
          </p>
          <PlaybookConditions book={book} reviewer={execution.reviewer} profiles={profiles} />
        </>
      ) : unavailable && !loading ? (
        <p role="status" className="text-caption text-warning">
          {t('missing')}
        </p>
      ) : null}
    </div>
  );
  return { execution, control, unavailable };
}
