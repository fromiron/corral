import type {
  ModelChoice,
  PlaybookPreference,
  PlaybookSnapshot,
  RegisteredCheck,
} from '@corral/contracts';
import { canonicalJson, effectiveContinuationLimit, resolveBuiltinPlaybook } from '@corral/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@corral/react/components';
import { BookOpen, Pin } from '@corral/react/icons';
import { type RefObject, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { AppCommand } from '../../../commandRegistry.ts';
import { type PlaybookContext, PlaybookFields } from '../../PlaybookFields.tsx';
import { builtinChoices, selectionOf, usePlaybookText } from '../../playbook.ts';

export type PlaybookDialog = 'pick' | 'edit' | null;

type Selection = PlaybookPreference | null | undefined;

export function usePlaybookPicker({
  context = {},
  loadChecks,
  draft,
  pinned,
  setDraft,
  pin,
  disabled,
  returnTo,
  onChoose,
  error,
}: {
  context?: PlaybookContext;
  loadChecks?: () => Promise<RegisteredCheck[]>;
  draft: Selection;
  pinned: PlaybookPreference | null;
  setDraft: (value: Selection) => void;
  pin?: (value: PlaybookPreference | null) => Promise<boolean>;
  disabled: boolean;
  returnTo: RefObject<HTMLTextAreaElement | null>;
  onChoose: () => void;
  error: string | null;
}) {
  const t = useTranslations('Playbooks');
  const { title, label, summary } = usePlaybookText();
  const [dialog, setDialog] = useState<PlaybookDialog>(null);
  const [checkLoad, setChecks] = useState<{ checks?: RegisteredCheck[] | null }>({});
  const edit = () => {
    setDialog('edit');
    if (!loadChecks) return;
    const pending = {};
    setChecks(pending);
    const show = (checks: RegisteredCheck[] | null) =>
      setChecks((current) => (current === pending ? { checks } : current));
    void loadChecks().then(show, () => show(null));
  };
  const current = draft === undefined ? pinned : draft;
  const item = current ?? pinned;
  const snapshot = item ? resolveBuiltinPlaybook(item) : null;
  const skipped = Boolean(pinned && draft === null);
  const scope = skipped ? t('skipped') : draft === undefined ? t('pinned') : t('once');
  const close = () => setDialog(null);
  const select = (next: Selection) => {
    if (disabled) return;
    setDraft(next);
    onChoose();
    close();
    returnTo.current?.focus();
  };
  const open = () => setDialog('pick');
  const commands: AppCommand[] = [
    {
      id: 'composer:playbook',
      title: t('title'),
      group: t('group'),
      slash: 'playbook',
      icon: BookOpen,
      disabled,
      keywords: builtinChoices.map(title),
      run: open,
    },
    ...builtinChoices.map((book) => ({
      id: `playbook:${book.id}`,
      title: title(book),
      group: t('title'),
      slash: book.id,
      icon: BookOpen,
      keywords: [book.content.name],
      detail: summary(book),
      disabled,
      run: () => select(selectionOf(book)),
    })),
  ];
  const updatePin = async (value: PlaybookPreference | null) => {
    if (pin && (await pin(value))) {
      setDraft(undefined);
      onChoose();
      close();
    }
  };
  return {
    current: current ?? undefined,
    edit,
    open,
    limit: effectiveContinuationLimit(
      context.hasGoal ? {} : undefined,
      skipped ? undefined : snapshot?.content,
    ),
    commands,
    chip: item ? (
      <Button
        variant="secondary"
        size="compact"
        disabled={disabled}
        data-testid="playbook-selection"
        aria-haspopup="dialog"
        className="mb-1 max-w-full"
        onClick={edit}
      >
        {draft === undefined ? <Pin /> : <BookOpen />}
        <span className="min-w-0 truncate">{label(item)}</span>
        <span className="shrink-0 text-muted-foreground">{scope}</span>
      </Button>
    ) : null,
    dialog: dialog ? (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !disabled) close();
        }}
      >
        <DialogContent size="lg" finalFocus={returnTo}>
          {dialog === 'pick' || !item ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('title')}</DialogTitle>
                <DialogDescription>{t('choose')}</DialogDescription>
              </DialogHeader>
              <DialogPanel>
                <ul className="m-0 grid list-none gap-1 p-0">
                  {builtinChoices.map((book) => (
                    <li key={book.id}>
                      <Button
                        variant="ghost"
                        className="h-auto w-full justify-start whitespace-normal py-2 text-left"
                        onClick={() => select(selectionOf(book))}
                      >
                        <span className="grid min-w-0 gap-1">
                          <span>{title(book)}</span>
                          <span className="text-caption font-normal text-muted-foreground">
                            {summary(book)}
                          </span>
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </DialogPanel>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{label(item)}</DialogTitle>
                <DialogDescription>{scope}</DialogDescription>
              </DialogHeader>
              {snapshot && !skipped ? (
                <PlaybookDetails
                  key={snapshot.hash}
                  context={{ ...context, ...checkLoad }}
                  book={snapshot}
                  selection={item}
                  name={label(item)}
                  disabled={disabled}
                  pinned={draft === undefined}
                  onPin={pin ? updatePin : undefined}
                  onApply={select}
                  error={error}
                  onPick={open}
                  onRemove={() => select(draft === undefined ? null : undefined)}
                />
              ) : (
                <>
                  <DialogPanel>
                    {skipped ? t('skipHint') : t('missing')}
                    {error ? (
                      <p role="alert" className="text-destructive">
                        {error}
                      </p>
                    ) : null}
                  </DialogPanel>
                  <DialogFooter>
                    {pinned ? (
                      <Button
                        variant="tertiary"
                        disabled={disabled}
                        onClick={() => void updatePin(null)}
                      >
                        {t('unpin')}
                      </Button>
                    ) : null}
                    <Button variant="secondary" disabled={disabled} onClick={open}>
                      {t('change')}
                    </Button>
                    <Button
                      variant="primary"
                      disabled={disabled}
                      onClick={() => select(skipped ? undefined : pinned ? null : undefined)}
                    >
                      {skipped ? t('restore') : t('remove')}
                    </Button>
                  </DialogFooter>
                </>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    ) : null,
  };
}

function PlaybookDetails({
  context,
  book,
  selection,
  name,
  pinned,
  disabled,
  onPin,
  onApply,
  onRemove,
  onPick,
  error,
}: {
  context: PlaybookContext;
  book: PlaybookSnapshot;
  selection: PlaybookPreference;
  name: string;
  pinned: boolean;
  disabled: boolean;
  onPin: ((value: PlaybookPreference | null) => Promise<void>) | undefined;
  onApply: (value: PlaybookPreference) => void;
  onRemove: () => void;
  onPick: () => void;
  error: string | null;
}) {
  const t = useTranslations('Playbooks');
  const [content, setContent] = useState(book.content);
  const [reviewer, setReviewer] = useState<ModelChoice | undefined>(selection.reviewer);
  const clean = { ...content, instructions: content.instructions.trim() };
  const valid =
    !!clean.instructions && !(content.independentReview && context.external && !reviewer);
  const { reviewer: previous, ...original } = selection;
  const model = content.independentReview ? reviewer : undefined;
  const edited = canonicalJson(book.content) !== canonicalJson(clean);
  const changed = edited || canonicalJson(previous ?? null) !== canonicalJson(model ?? null);
  const selected: PlaybookPreference = {
    ...(edited ? { kind: 'draft' as const, content: { ...clean, name } } : original),
    ...(model ? { reviewer: model } : {}),
  };
  return (
    <>
      <DialogPanel className="grid gap-3">
        <PlaybookFields
          context={context}
          content={content}
          setContent={setContent}
          reviewer={reviewer}
          setReviewer={setReviewer}
          disabled={disabled}
        />
        <div className="flex flex-wrap gap-1">
          <Button variant="tertiary" size="compact" disabled={disabled} onClick={onPick}>
            {t('change')}
          </Button>
          <Button variant="tertiary" size="compact" disabled={disabled} onClick={onRemove}>
            {pinned ? t('skip') : t('remove')}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        {onPin ? (
          <Button
            variant="secondary"
            disabled={disabled || !valid}
            onClick={() => void onPin(pinned && !changed ? null : selected)}
          >
            {pinned && !changed ? t('unpin') : t('pin')}
          </Button>
        ) : null}
        <Button variant="primary" disabled={disabled || !valid} onClick={() => onApply(selected)}>
          {t('apply')}
        </Button>
      </DialogFooter>
    </>
  );
}
