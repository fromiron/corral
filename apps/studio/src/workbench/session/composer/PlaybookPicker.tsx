import type { PlaybookSelection, PlaybookSnapshot } from '@corral/contracts';
import { resolveBuiltinPlaybook } from '@corral/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Textarea,
} from '@corral/react/components';
import { BookOpen, Pin } from '@corral/react/icons';
import { type RefObject, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { AppCommand } from '../../../commandRegistry.ts';
import { builtinChoices, selectionOf, usePlaybookText } from '../../playbook.ts';

export type PlaybookDialog = 'pick' | 'edit' | null;

type Selection = PlaybookSelection | null | undefined;

export function usePlaybookPicker({
  draft,
  pinned,
  setDraft,
  pin,
  disabled,
  returnTo,
  onChoose,
  error,
}: {
  draft: Selection;
  pinned: PlaybookSelection | null;
  setDraft: (value: Selection) => void;
  pin?: (value: PlaybookSelection | null) => Promise<boolean>;
  disabled: boolean;
  returnTo: RefObject<HTMLTextAreaElement | null>;
  onChoose: () => void;
  error: string | null;
}) {
  const t = useTranslations('Playbooks');
  const { title, label, summary } = usePlaybookText();
  const [dialog, setDialog] = useState<PlaybookDialog>(null);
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
  const updatePin = async (value: PlaybookSelection | null) => {
    if (pin && (await pin(value))) {
      setDraft(undefined);
      onChoose();
      close();
    }
  };
  return {
    current: current ?? undefined,
    open,
    commands,
    chip: item ? (
      <Button
        variant="secondary"
        size="compact"
        disabled={disabled}
        data-testid="playbook-selection"
        aria-haspopup="dialog"
        className="mb-1 max-w-full"
        onClick={() => setDialog('edit')}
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
  book: PlaybookSnapshot;
  selection: PlaybookSelection;
  name: string;
  pinned: boolean;
  disabled: boolean;
  onPin: ((value: PlaybookSelection | null) => Promise<void>) | undefined;
  onApply: (value: PlaybookSelection) => void;
  onRemove: () => void;
  onPick: () => void;
  error: string | null;
}) {
  const t = useTranslations('Playbooks');
  const content = book.content;
  const [text, setText] = useState(content.instructions);
  const instructions = text.trim();
  const valid = instructions.length > 0;
  const changed = content.instructions !== instructions;
  const selected: PlaybookSelection = changed
    ? { kind: 'draft', content: { ...content, name, instructions } }
    : selection;
  const conditions = [
    ...content.checkIds,
    ...(content.independentReview ? [t('review')] : []),
    ...(content.userApproval ? [t('approval')] : []),
  ];
  return (
    <>
      <DialogPanel className="grid gap-3">
        <label className="grid gap-1">
          {t('instructions')}
          <Textarea
            rows={6}
            value={text}
            maxLength={20000}
            disabled={disabled}
            onChange={(event) => setText(event.currentTarget.value)}
          />
        </label>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption">
          <dt>{t('skills')}</dt>
          <dd className="m-0 break-words text-muted-foreground">
            {content.skills.map((skill) => skill.entry).join(', ') || t('none')}
          </dd>
          <dt>{t('conditions')}</dt>
          <dd className="m-0 break-words text-muted-foreground">
            {conditions.join(', ') || t('none')}
          </dd>
          <dt>{t('continuations')}</dt>
          <dd className="m-0 text-muted-foreground">
            {t('max', { count: content.maxContinuations ?? 0 })}
          </dd>
          <dt>{t('calls')}</dt>
          <dd className="m-0 text-muted-foreground">
            {content.independentReview || content.parallelInvestigation || content.maxContinuations
              ? t('possible')
              : t('none')}
          </dd>
        </dl>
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
