import { GitAuthor, type ProjectGitAuthor } from '@corral/contracts';
import { Button, cn, Input } from '@corral/react/components';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';

type Draft = { name: string; email: string };
export interface GitAuthorModel {
  known: GitAuthor | null;
  draft: Draft | null;
  open: boolean;
  asked: boolean;
  invalid: boolean;
  blocked: boolean;
  provided: GitAuthor | undefined;
  edit(): void;
  revert(): void;
  change(draft: Draft): void;
  require(): void;
  settled(used?: GitAuthor): void;
}

const EMPTY: Draft = { name: '', email: '' };
const PASTED = /^\s*([^<>]+?)\s*<([^<>\s]+)>\s*$/;
const REFUSED = /[<>\p{Cc}]/u;

export type GitAuthorRead = { projectId: string; value: ProjectGitAuthor };

export function useGitAuthor(
  projectId: string,
  read: GitAuthorRead | null,
  adopt: (read: GitAuthorRead) => void,
): GitAuthorModel {
  const [typing, setTyping] = useState<{ projectId: string; draft: Draft | null; asked: boolean }>({
    projectId,
    draft: null,
    asked: false,
  });
  const current = read?.projectId === projectId ? read.value : null;
  const { draft, asked } = typing.projectId === projectId ? typing : { draft: null, asked: false };
  const known = current?.author ?? null;
  const open = draft !== null || asked || current?.source === 'none';
  const typed = draft ?? EMPTY;
  const parsed = open ? GitAuthor.safeParse(typed) : null;
  const same =
    parsed?.success &&
    known !== null &&
    known.name === parsed.data.name &&
    known.email === parsed.data.email;
  return {
    known,
    draft,
    open,
    asked,
    invalid: open && (REFUSED.test(typed.name) || REFUSED.test(typed.email)),
    blocked: open && !parsed?.success,
    provided: parsed?.success && !same ? parsed.data : undefined,
    edit: () => setTyping({ projectId, draft: known ? { ...known } : EMPTY, asked }),
    revert: () => setTyping({ projectId, draft: null, asked: false }),
    change: (next) => setTyping({ projectId, draft: next, asked }),
    require: () => setTyping({ projectId, draft, asked: true }),
    settled: (used) => {
      setTyping({ projectId, draft: null, asked: false });
      if (used)
        adopt({
          projectId,
          value: { source: 'remembered', author: { name: used.name, email: used.email } },
        });
    },
  };
}

export function GitAuthorField({
  model,
  label,
  disabled = false,
}: {
  model: GitAuthorModel;
  label: string;
  disabled?: boolean;
}) {
  const t = useTranslations('Git.author');
  const id = useId();
  if (!model.open && !model.known) return null;
  const typed = model.draft ?? EMPTY;
  return (
    <fieldset aria-labelledby={id} className="flex min-w-0 flex-col gap-1 text-caption">
      <div className={cn('flex min-w-0 items-center gap-x-2 gap-y-1', model.open && 'flex-wrap')}>
        <span id={id} className="shrink-0 text-muted-foreground">
          {label}
        </span>
        {model.open ? (
          <>
            <Input
              className="min-w-32 flex-1"
              aria-label={t('name')}
              placeholder={t('name')}
              autoComplete="name"
              maxLength={200}
              disabled={disabled}
              aria-invalid={REFUSED.test(typed.name) || undefined}
              value={typed.name}
              onChange={(event) => {
                const pasted = PASTED.exec(event.target.value);
                model.change(
                  pasted?.[1] && pasted[2]
                    ? { name: pasted[1], email: pasted[2] }
                    : { ...typed, name: event.target.value },
                );
              }}
            />
            <Input
              className="min-w-40 flex-1"
              inputMode="email"
              aria-label={t('email')}
              placeholder={t('email')}
              autoComplete="email"
              maxLength={320}
              disabled={disabled}
              aria-invalid={REFUSED.test(typed.email) || undefined}
              value={typed.email}
              onChange={(event) => model.change({ ...typed, email: event.target.value })}
            />
            {model.draft && model.known && !model.asked ? (
              <Button type="button" variant="ghost" disabled={disabled} onClick={model.revert}>
                {t('keep')}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <span className="flex min-w-0 flex-wrap gap-x-[0.5ch] wrap-anywhere">
              <span>{model.known?.name}</span>
              <span>{` <${model.known?.email}>`}</span>
            </span>
            <Button
              type="button"
              variant="ghost"
              className="shrink-0"
              disabled={disabled}
              onClick={model.edit}
            >
              {t('change')}
            </Button>
          </>
        )}
      </div>
      {model.invalid ? (
        <p role="alert" className="text-destructive">
          {t('invalid')}
        </p>
      ) : model.asked && model.blocked ? (
        <p role="alert" className="text-destructive">
          {t('required')}
        </p>
      ) : null}
    </fieldset>
  );
}
