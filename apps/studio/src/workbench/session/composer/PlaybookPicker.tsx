import type {
  ModelChoice,
  PlaybookFile,
  PlaybookPreference,
  PlaybookSnapshot,
  RegisteredCheck,
} from '@corral/contracts';
import { canonicalJson, effectiveContinuationLimit } from '@corral/core';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
} from '@corral/react/components';
import { BookOpen, Pin } from '@corral/react/icons';
import { type RefObject, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { AppCommand } from '../../../commandRegistry.ts';
import type { StudioServices } from '../../../services.tsx';
import {
  BookOrigin,
  PlaybookIssues,
  ReviewBook,
  useBookVersion,
  usePlaybooks,
} from '../../PlaybookCatalog.tsx';
import { usePlaybookEditor } from '../../PlaybookEditor.tsx';
import { type PlaybookContext, PlaybookFields } from '../../PlaybookFields.tsx';
import { bookKey, preferenceOf, selectionOf, usePlaybookText } from '../../playbook.ts';

export type PlaybookDialog = 'pick' | 'edit' | null;

type Selection = PlaybookPreference | null | undefined;

export function usePlaybookPicker({
  projectId = '',
  sessionId,
  transport,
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
  projectId?: string;
  sessionId?: string;
  transport?: StudioServices['transport'];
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
  const [review, setReview] = useState<PlaybookFile | null>(null);
  const showFiles = item?.kind === 'saved' && item.ref.scope !== 'builtin';
  const library = usePlaybooks(transport, projectId, sessionId, !!dialog || showFiles);
  const { catalog } = library;
  const { title, summary, builtinChoices } = usePlaybookText(catalog);
  const { snapshot, loading } = useBookVersion(transport, projectId, sessionId, item, library);
  const name = snapshot ? title(snapshot) : loading ? t('loadingLibrary') : t('unavailable');
  const selectedFile =
    showFiles && snapshot
      ? catalog?.files.find((f) => bookKey(f.snapshot) === bookKey(snapshot))
      : undefined;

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
  const remove = () => select(draft === undefined && pinned ? null : undefined);
  const open = () => {
    library.refresh();
    setDialog('pick');
  };
  const editor = usePlaybookEditor({
    projectId,
    sessionId,
    context,
    onApply: select,
    refresh: library.refresh,
  });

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
    snapshot: current ? snapshot : null,
    loading,
    skipChecks:
      current &&
      snapshot?.content.checkIds.length &&
      (snapshot.scope !== 'repository' || selectedFile?.trusted)
        ? () =>
            select({
              kind: 'draft',
              content: { ...snapshot.content, checkIds: [] },
              ...(current.reviewer ? { reviewer: current.reviewer } : {}),
            })
        : undefined,
    improve: (runId: string) => editor.open({ runId }),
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
        className="mb-1 max-w-full self-start"
        onClick={edit}
      >
        {draft === undefined ? <Pin /> : <BookOpen />}
        <span className="min-w-0 truncate">{name}</span>
        <span className="shrink-0 text-muted-foreground">{scope}</span>
      </Button>
    ) : null,
    dialog:
      editor.dialog ??
      (review ? (
        <ReviewBook
          file={review}
          projectId={projectId}
          sessionId={sessionId}
          refresh={library.refresh}
          onClose={() => {
            setReview(null);
            open();
          }}
        />
      ) : dialog ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !disabled) close();
          }}
        >
          <DialogContent className="flex flex-col" size="lg" finalFocus={returnTo}>
            {dialog === 'pick' || !item ? (
              <>
                <DialogHeader className="shrink-0">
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
                            <span
                              className="text-caption text-muted-foreground"
                              style={{ fontVariationSettings: fontWeights.normal }}
                            >
                              {summary(book)}
                            </span>
                          </span>
                        </Button>
                      </li>
                    ))}
                    {catalog?.files.map((file) => (
                      <li key={bookKey(file.snapshot)} className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          className="h-auto min-w-0 flex-1 justify-start whitespace-normal py-2 text-left"
                          onClick={() => {
                            if (!file.trusted) {
                              close();
                              setReview(file);
                              return;
                            }
                            select(preferenceOf(file.snapshot));
                          }}
                        >
                          <span className="grid min-w-0 gap-1">
                            <span className="break-words">{title(file.snapshot)}</span>
                            <BookOrigin file={file} />
                            <span
                              className="line-clamp-2 text-caption text-muted-foreground"
                              style={{ fontVariationSettings: fontWeights.normal }}
                            >
                              {summary(file.snapshot)}
                            </span>
                          </span>
                        </Button>
                        {file.target.scope === 'repository' && file.trusted ? (
                          <Button
                            variant="tertiary"
                            size="compact"
                            onClick={() => {
                              close();
                              setReview(file);
                            }}
                          >
                            {t('reviewed')}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {library.loading && transport?.playbookCatalog ? (
                    <span role="status" className="text-caption text-muted-foreground">
                      {t('loadingLibrary')}
                    </span>
                  ) : null}
                  <PlaybookIssues {...library} />
                </DialogPanel>
                {transport?.savePlaybook ? (
                  <DialogFooter className="shrink-0 flex-wrap">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        close();
                        editor.open();
                      }}
                    >
                      {t('create')}
                    </Button>
                  </DialogFooter>
                ) : null}
              </>
            ) : (
              <>
                <DialogHeader className="shrink-0">
                  <DialogTitle>{loading && !snapshot ? t('title') : name}</DialogTitle>
                  <DialogDescription>{scope}</DialogDescription>
                </DialogHeader>
                {loading && !snapshot && !skipped ? (
                  <DialogPanel>
                    <span role="status">{t('loadingLibrary')}</span>
                  </DialogPanel>
                ) : selectedFile && !selectedFile.trusted && !skipped ? (
                  <>
                    <DialogPanel>
                      <BookOrigin file={selectedFile} />
                    </DialogPanel>
                    <DialogFooter className="shrink-0 flex-wrap">
                      <Button variant="secondary" onClick={remove}>
                        {t('remove')}
                      </Button>
                      <Button
                        variant="primary"
                        onClick={() => {
                          close();
                          setReview(selectedFile);
                        }}
                      >
                        {t('reviewBook', { name: title(selectedFile.snapshot) })}
                      </Button>
                    </DialogFooter>
                  </>
                ) : snapshot && !skipped ? (
                  <PlaybookDetails
                    key={snapshot.hash}
                    context={{ ...context, ...checkLoad }}
                    book={snapshot}
                    selection={item}
                    name={name}
                    disabled={disabled}
                    pinned={draft === undefined}
                    onPin={pin ? updatePin : undefined}
                    onApply={select}
                    error={error}
                    onPick={open}
                    onSave={
                      transport?.savePlaybook
                        ? (content, reviewer) => {
                            close();
                            editor.open({ book: snapshot, content, reviewer });
                          }
                        : undefined
                    }
                    onRemove={remove}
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
                    <DialogFooter className="shrink-0 flex-wrap">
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
                      <Button variant="primary" disabled={disabled} onClick={remove}>
                        {skipped ? t('restore') : t('remove')}
                      </Button>
                    </DialogFooter>
                  </>
                )}
              </>
            )}
          </DialogContent>
        </Dialog>
      ) : null),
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
  onSave,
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
  onSave: ((content: PlaybookSnapshot['content'], reviewer?: ModelChoice) => void) | undefined;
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
          {onSave ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={disabled || !valid}
              onClick={() => onSave({ ...clean, name }, model)}
            >
              {t(book.scope === 'builtin' ? 'saveCopy' : 'save')}
            </Button>
          ) : null}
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
      <DialogFooter className="shrink-0 flex-wrap">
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
