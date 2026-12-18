import { ApiError } from '@corral/client';
import {
  type ModelChoice,
  type PlaybookContent,
  type PlaybookFile,
  PlaybookFileId,
  type PlaybookLocation,
  type PlaybookPreference,
  type PlaybookPreview,
  type PlaybookSnapshot,
} from '@corral/contracts';
import { canonicalJson, effectiveContinuationLimit, sha256Hex } from '@corral/core';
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
  Input,
  Select,
  Textarea,
} from '@corral/react/components';
import { type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { SharedBookText, useBookTrust } from './PlaybookCatalog.tsx';
import { type PlaybookContext, PlaybookFields } from './PlaybookFields.tsx';
import { bookKey, preferenceOf, saveReviewer, selectionOf, usePlaybookText } from './playbook.ts';
import { useReading } from './reading.ts';

type Source = {
  book?: PlaybookSnapshot;
  runId?: string;
  content?: PlaybookContent;
  reviewer?: ModelChoice | undefined;
};
type EditorProps = {
  projectId: string;
  sessionId?: string | undefined;
  context: PlaybookContext;
  onApply: (selection: PlaybookPreference) => void;
  refresh: () => void;
};
type Draft = {
  content: PlaybookContent;
  reviewer?: ModelChoice | undefined;
  target: PlaybookLocation;
  base: PlaybookFile | undefined;
  copyId: string;
  feedback: string;
  suggestionModel?: string;
  uncertain?: string | undefined;
};
type Preview = { proposal: PlaybookPreview; commandId: string };
const newFileId = () => `method-${crypto.randomUUID().slice(0, 8)}`;
const newBook = (): PlaybookContent => ({
  version: 1,
  id: newFileId(),
  name: '',
  instructions: '',
  skills: [],
  checkIds: [],
  independentReview: false,
  userApproval: false,
  parallelInvestigation: false,
});

export function usePlaybookEditor(props: EditorProps) {
  const [source, setSource] = useState<Source | null>(null);
  const drafts = useRef(new Map<string, Draft>());
  const origin = source?.runId ?? (source?.book ? bookKey(source.book) : 'new');
  const edits = source?.content
    ? sha256Hex(canonicalJson([source.content, source.reviewer ?? null]))
    : '';
  const key = `${props.projectId}/${props.sessionId ?? ''}/${origin}/${edits}`;
  return {
    open: (next: Source = {}) => setSource(next),
    dialog: source ? (
      <Editor
        key={key}
        {...props}
        source={source}
        previous={drafts.current.get(key)}
        close={(draft) => {
          if (draft) drafts.current.set(key, draft);
          else drafts.current.delete(key);
          setSource(null);
        }}
      />
    ) : null,
  };
}

function Editor({
  source,
  previous,
  close,
  ...props
}: EditorProps & { source: Source; previous: Draft | undefined; close: (draft?: Draft) => void }) {
  const { projectId, sessionId } = props;
  const { transport, harnesses, mode } = useServices();
  const { title } = usePlaybookText();
  const t = useTranslations('Playbooks');
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const current = useRef<Draft | undefined>(previous);
  const initial = useReading(projectId, String(attempt), async () => {
    const [catalog, record, checks] = await Promise.all([
      transport.playbookCatalog?.(projectId, sessionId),
      source.runId ? transport.getRunSnapshot(source.runId) : null,
      harnesses
        ?.projectTools?.(projectId)
        .then((value) => value?.checks ?? [])
        .catch(() => null) ?? props.context.checks,
    ]);
    if (source.runId && !record) throw Error();
    if (mode === 'browser' && record) {
      const book = record.playbook;
      return {
        book,
        example: book
          ? { ...book.content, name: title(book) }
          : { ...newBook(), name: t('tryInstructions') },
      };
    }
    if (!catalog) throw Error();
    const book = source.book ?? record?.playbook;
    const file = book
      ? catalog.files.find(
          (f) =>
            bookKey(f.snapshot) === bookKey(book) &&
            f.trusted &&
            catalog.locations.some((loc) => loc.key === f.target.key),
        )
      : undefined;
    const selected = book ? preferenceOf(book) : null;
    const reviewer = source.content ? source.reviewer : (record?.reviewer ?? selected?.reviewer);
    const target =
      file?.target ??
      catalog.locations.find((loc) => loc.scope === 'project') ??
      catalog.locations[0];
    if (!target) throw Error();
    const content = source.content ?? book?.content ?? newBook();
    const copyId = book ? newFileId() : content.id;
    const draft: Draft = previous ?? {
      base: file,
      content: {
        ...content,
        id: file?.snapshot.id ?? copyId,
        name: book?.scope === 'builtin' && !source.content ? title(book) : content.name,
      },
      reviewer,
      target,
      copyId,
      feedback: '',
    };
    return { draft, locations: catalog.locations, book, checks };
  });
  const ready = initial.state === 'ready' ? initial.value : null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close(current.current);
      }}
    >
      <DialogContent className="flex flex-col" size="lg">
        <DialogHeader className="shrink-0">
          <DialogTitle>
            {t(
              source.runId
                ? ready?.book
                  ? 'improve'
                  : mode === 'browser'
                    ? 'tryInstructions'
                    : 'saveFromAnswer'
                : source.book
                  ? 'editBook'
                  : 'create',
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              mode === 'browser'
                ? 'demoInstructions'
                : ready?.book?.scope === 'builtin'
                  ? 'copyHint'
                  : 'editHint',
            )}
          </DialogDescription>
        </DialogHeader>
        {ready?.example ? (
          <ExampleInstructions
            content={ready.example}
            close={() => close()}
            apply={props.onApply}
          />
        ) : ready ? (
          <EditFields
            {...props}
            initial={ready.draft}
            original={ready.book?.content}
            current={current}
            context={{
              ...props.context,
              checks: ready.checks,
              loadSkills: harnesses?.entries ? () => harnesses.entries() : undefined,
            }}
            locations={ready.locations}
            changed={
              !!ready.book && !['builtin', 'draft'].includes(ready.book.scope) && !ready.draft.base
            }
            busy={busy}
            setBusy={setBusy}
            close={close}
          />
        ) : (
          <DialogPanel>
            {initial.state === 'failed' ? (
              <div role="alert">
                {t('unavailableFile')}
                <Button size="compact" variant="secondary" onClick={() => retry((n) => n + 1)}>
                  {t('retry')}
                </Button>
              </div>
            ) : (
              <span role="status">{t('loadingLibrary')}</span>
            )}
          </DialogPanel>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ExampleInstructions({
  content,
  close,
  apply,
}: {
  content: PlaybookContent;
  close: () => void;
  apply: EditorProps['onApply'];
}) {
  const t = useTranslations('Playbooks');
  const [text, edit] = useState(content.instructions);
  return (
    <>
      <DialogPanel>
        <label className="grid gap-1">
          {t('instructions')}
          <Textarea
            autoFocus
            rows={6}
            value={text}
            maxLength={20000}
            onChange={(event) => edit(event.currentTarget.value)}
          />
        </label>
      </DialogPanel>
      <DialogFooter className="shrink-0 flex-wrap">
        <Button variant="secondary" onClick={close}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={!text.trim()}
          onClick={() => {
            close();
            apply({ kind: 'draft', content: { ...content, instructions: text.trim() } });
          }}
        >
          {t('apply')}
        </Button>
      </DialogFooter>
    </>
  );
}

function EditFields({
  projectId,
  sessionId,
  context,
  refresh,
  onApply,
  initial,
  original,
  current,
  locations,
  changed,
  busy,
  setBusy,
  close,
}: EditorProps & {
  initial: Draft;
  original: PlaybookContent | undefined;
  current: RefObject<Draft | undefined>;
  locations: PlaybookLocation[];
  changed: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  close: (draft?: Draft) => void;
}) {
  const { transport } = useServices();
  const t = useTranslations('Playbooks');
  const [draft, update] = useState(initial);
  const [suggestion, setSuggestion] = useState<string>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saved, setSaved] = useState<PlaybookFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trust = useBookTrust(projectId, sessionId, refresh);
  const { base, content, target, reviewer, feedback } = draft;
  const updating =
    base?.target.key === target.key && content.id === base.snapshot.id ? base : undefined;
  const history = useReading(updating?.target.key ?? '', updating?.snapshot.id ?? '', async () =>
    updating
      ? ((
          await transport.playbookVersions?.(
            projectId,
            updating.target.scope,
            updating.snapshot.id,
            sessionId,
          )
        )?.filter((version) => version.version.revision < updating.version.revision) ?? [])
      : [],
  );
  const change = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    if (
      next.content.instructions !== content.instructions ||
      next.feedback !== feedback ||
      next.suggestionModel !== draft.suggestionModel
    )
      next.uncertain = undefined;
    current.current = next;
    update(next);
    setPreview(null);
    setError(null);
  };
  const clean = {
    ...content,
    name: content.name.trim(),
    instructions: content.instructions.trim(),
  };
  const chosen = clean.independentReview ? reviewer : undefined;
  const valid = !!clean.name && !!clean.instructions;
  const fileNameValid = PlaybookFileId.safeParse(content.id).success;
  const [savedReviewer] = useState(
    () => initial.base && preferenceOf(initial.base.snapshot).reviewer,
  );
  const priorReviewer = updating && savedReviewer;
  const reviewerChanged = canonicalJson(priorReviewer ?? null) !== canonicalJson(chosen ?? null);
  const deviceOnly = preview?.proposal.alreadyPresent && updating && reviewerChanged;
  const label = (model?: ModelChoice) =>
    model
      ? (context.profiles?.find((profile) => profile.profileId === model.modelProfile)?.label ??
        model.modelProfile)
      : t('sameWriter');
  const apply = (selection: PlaybookPreference) => {
    close();
    onApply({ ...selection, ...(chosen ? { reviewer: chosen } : {}) });
  };
  const location = {
    target,
    expected: updating?.version ?? null,
    ...(sessionId ? { sessionId } : {}),
  };
  const submit = async () => {
    if (busy || !valid || !fileNameValid || !transport.previewPlaybook || !transport.savePlaybook)
      return;
    setBusy(true);
    setError(null);
    try {
      if (!preview) {
        const proposal = await transport.previewPlaybook(projectId, {
          ...location,
          content: clean,
          ...(feedback.trim() ? { feedback: feedback.trim() } : {}),
        });
        setPreview({ proposal, commandId: `book_${crypto.randomUUID()}` });
      } else {
        if (preview.proposal.alreadyPresent && !deviceOnly) return;
        const file = deviceOnly
          ? updating
          : await transport.savePlaybook(projectId, {
              ...location,
              content: preview.proposal.content,
              commandId: preview.commandId,
            });
        if (!saveReviewer(file.snapshot, chosen) && (chosen || deviceOnly)) {
          setError('reviewerStorage');
          return;
        }
        current.current = undefined;
        setSaved(file);
        refresh();
      }
    } catch (reason) {
      const conflict = reason instanceof Error && 'status' in reason && reason.status === 409;
      setError(conflict ? 'stale' : preview ? 'failedSave' : 'failedPreview');
    } finally {
      setBusy(false);
    }
  };
  const saveCopy = () => {
    const id = newFileId();
    change({ base: undefined, content: { ...content, id }, copyId: id });
  };
  const waiting = busy || trust.posting;
  const available = context.profiles?.filter((profile) => profile.available) ?? [];
  const problem = trust.failure ? 'stale' : error;
  return (
    <>
      <DialogPanel className="grid min-w-0 gap-3 text-body">
        {saved ? (
          <div className="grid min-w-0 gap-2">
            <strong role="status" className="break-words">
              {deviceOnly ? t('reviewerSaved') : t('saved', { name: saved.snapshot.content.name })}
            </strong>
            <p className="m-0 text-muted-foreground">
              {t(saved.trusted ? 'savedHint' : 'sharedSaved')}
            </p>
            {!saved.trusted ? <SharedBookText file={saved} /> : null}
          </div>
        ) : suggestion ? (
          <>
            <strong>{t('suggestOriginal')}</strong>
            <p className="m-0 whitespace-pre-wrap break-words text-muted-foreground">
              {content.instructions}
            </p>
            <strong>{t('suggestNew')}</strong>
            <p role="status" className="m-0 whitespace-pre-wrap break-words">
              {suggestion}
            </p>
            <p className="m-0 text-caption text-muted-foreground">{t('suggestDraft')}</p>
          </>
        ) : preview ? (
          <>
            {!deviceOnly ? (
              <PreviewChanges
                proposal={preview.proposal}
                original={updating?.snapshot.content ?? original}
                context={context}
                target={target}
              />
            ) : null}
            {clean.independentReview && reviewerChanged ? (
              <div className="grid gap-1 wrap-anywhere">
                <strong>{t('reviewer')}</strong>
                {updating ? (
                  <del className="text-muted-foreground">{label(priorReviewer)}</del>
                ) : null}
                <span>{label(chosen)}</span>
                <span className="text-caption text-muted-foreground">{t('modelDevice')}</span>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {changed ? (
              <p role="status" className="m-0 text-caption text-warning">
                {t('versionChanged')}
              </p>
            ) : null}
            <label className="grid gap-1">
              {t('bookName')}
              <Input
                maxLength={120}
                value={content.name}
                disabled={waiting}
                onChange={(e) => change({ content: { ...content, name: e.currentTarget.value } })}
              />
            </label>
            <PlaybookFields
              content={content}
              context={context}
              reviewer={reviewer}
              setReviewer={(value) => change({ reviewer: value })}
              setContent={(value) => change({ content: value })}
              disabled={waiting}
            >
              <details open={!!feedback || undefined}>
                <summary className="cursor-pointer">{t('feedback')}</summary>
                <p className="text-caption text-muted-foreground">{t('feedbackHint')}</p>
                <Textarea
                  rows={2}
                  maxLength={10000}
                  aria-label={t('feedback')}
                  value={feedback}
                  onChange={(e) => change({ feedback: e.currentTarget.value })}
                  disabled={waiting}
                />
                {feedback.trim() && transport.suggestPlaybook && available.length ? (
                  <SuggestInstructions
                    profiles={available}
                    draft={draft}
                    change={change}
                    disabled={waiting}
                    setBusy={setBusy}
                    show={setSuggestion}
                  />
                ) : null}
              </details>
            </PlaybookFields>
            {content.independentReview ? (
              <span className="text-caption text-muted-foreground">{t('modelDevice')}</span>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('location')}</span>
              <Select
                label={t('location')}
                value={target.key}
                options={locations.map((loc) => ({
                  value: loc.key,
                  label: t(`scope.${loc.scope}`),
                }))}
                disabled={waiting}
                onValueChange={(key) => {
                  const next = locations.find((l) => l.key === key);
                  if (next)
                    change({
                      target: next,
                      content: {
                        ...content,
                        id:
                          base?.target.key === key
                            ? base.snapshot.id
                            : next.scope === 'repository' ||
                                PlaybookFileId.safeParse(draft.copyId).success
                              ? draft.copyId
                              : newFileId(),
                      },
                    });
                }}
              />
            </div>
            {target.scope === 'repository' ? (
              <>
                <p className="m-0 text-caption text-muted-foreground">{t('sharedHint')}</p>
                <label className="grid gap-1">
                  {t('bookPath')}
                  <Input
                    maxLength={120}
                    value={content.id}
                    disabled={waiting || !!updating}
                    onChange={(e) =>
                      change({
                        copyId: e.currentTarget.value,
                        content: { ...content, id: e.currentTarget.value },
                      })
                    }
                  />
                </label>
                {!fileNameValid ? (
                  <p role="alert" className="text-caption text-danger">
                    {t('fileIdHint')}
                  </p>
                ) : null}
              </>
            ) : null}
            {history.value?.length ? (
              <details>
                <summary className="cursor-pointer">{t('history')}</summary>
                {history.value.map((item) => (
                  <div
                    key={item.version.revision}
                    className="mt-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <span>
                      {item.snapshot.content.name} · {item.snapshot.hash.slice(0, 8)}
                    </span>
                    <Button
                      variant="secondary"
                      size="compact"
                      disabled={waiting}
                      onClick={() => change({ content: item.snapshot.content, feedback: '' })}
                    >
                      {t('restoreVersion', { n: item.version.revision })}
                    </Button>
                  </div>
                ))}
              </details>
            ) : null}
          </>
        )}
        {problem ? (
          <div role="alert" className="grid gap-1 text-caption text-danger">
            <span>{t(problem)}</span>
            {error === 'stale' && !saved ? (
              <Button variant="secondary" size="compact" disabled={waiting} onClick={saveCopy}>
                {t('asNew')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </DialogPanel>
      <DialogFooter className="shrink-0 flex-wrap">
        {saved ? (
          <>
            <Button variant="secondary" disabled={waiting} onClick={() => close()}>
              {t('done')}
            </Button>
            {saved.trusted ? (
              <Button variant="primary" onClick={() => apply(selectionOf(saved.snapshot))}>
                {t('apply')}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={waiting || trust.failure}
                onClick={async () => {
                  if (await trust.change(saved)) setSaved({ ...saved, trusted: true });
                }}
              >
                {t('trustBook')}
              </Button>
            )}
          </>
        ) : suggestion ? (
          <>
            <Button variant="secondary" onClick={() => setSuggestion(undefined)}>
              {t('discardSuggestion')}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                change({ content: { ...content, instructions: suggestion }, feedback: '' });
                setSuggestion(undefined);
              }}
            >
              {t('useSuggestion')}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="tertiary"
              disabled={waiting}
              onClick={() => {
                if (preview) {
                  setPreview(null);
                  setError(null);
                } else close(draft);
              }}
            >
              {t(preview ? 'back' : 'cancel')}
            </Button>
            {preview || !feedback.trim() ? (
              <Button
                variant="secondary"
                disabled={
                  !valid || waiting || !!(context.external && clean.independentReview && !reviewer)
                }
                onClick={() =>
                  apply({
                    kind: 'draft',
                    content:
                      preview?.proposal.content ??
                      (fileNameValid ? clean : { ...clean, id: newFileId() }),
                  })
                }
              >
                {t('apply')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              disabled={
                waiting ||
                !valid ||
                !fileNameValid ||
                (preview?.proposal.alreadyPresent && !deviceOnly) ||
                error === 'stale'
              }
              onClick={submit}
            >
              {t(deviceOnly ? 'saveReviewer' : preview ? 'save' : 'preview')}
            </Button>
          </>
        )}
      </DialogFooter>
    </>
  );
}

function SuggestInstructions({
  profiles,
  draft,
  change,
  disabled,
  setBusy,
  show,
}: {
  profiles: NonNullable<PlaybookContext['profiles']>;
  draft: Draft;
  change: (patch: Partial<Draft>) => void;
  disabled: boolean;
  setBusy: (value: boolean) => void;
  show: (value: string) => void;
}) {
  const { transport } = useServices();
  const t = useTranslations('Playbooks');
  const [pending, setPending] = useState<AbortController>();
  const [failed, setFailed] = useState(false);
  const selected = draft.suggestionModel
    ? profiles.find((profile) => profile.profileId === draft.suggestionModel)
    : profiles[0];
  const request = async () => {
    if (!selected || disabled || !transport.suggestPlaybook) return;
    const profileId = selected.profileId;
    const operationId = draft.uncertain ?? `suggest_${crypto.randomUUID()}`;
    const controller = new AbortController();
    setPending(controller);
    setBusy(true);
    setFailed(false);
    try {
      const result = await transport.suggestPlaybook(
        {
          profileId,
          operationId,
          instructions: draft.content.instructions,
          feedback: draft.feedback,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        change({ suggestionModel: profileId, uncertain: undefined });
        show(result.instructions);
      }
    } catch (error) {
      if (!controller.signal.aborted || error !== controller.signal.reason) {
        const uncertain =
          !(error instanceof ApiError) ||
          error.code === 'REQUEST_OUTCOME_UNKNOWN' ||
          error.code === 'UNKNOWN';
        change({ suggestionModel: profileId, uncertain: uncertain ? operationId : undefined });
        setFailed(!uncertain);
      }
    } finally {
      setPending(undefined);
      setBusy(false);
    }
  };
  return (
    <div className="mt-2 grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select
          label={t('suggestModel')}
          disabled={disabled}
          value={selected?.profileId ?? ''}
          options={profiles.map((profile) => ({ label: profile.label, value: profile.profileId }))}
          onValueChange={(value) => {
            change({ suggestionModel: value, uncertain: undefined });
            setFailed(false);
          }}
        />
        {pending ? (
          <Button variant="secondary" size="compact" onClick={() => pending.abort()}>
            {t('suggestStop')}
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="compact"
            disabled={disabled || !selected}
            onClick={request}
          >
            {t(draft.uncertain ? 'suggestRecover' : 'suggest')}
          </Button>
        )}
      </div>
      {selected ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t('suggestOnly', { model: selected.label })}
        </p>
      ) : null}
      {draft.uncertain || failed || !selected ? (
        <span className="text-caption text-danger" role="alert">
          {t(draft.uncertain ? 'suggestUnknown' : 'suggestFailed')}
        </span>
      ) : null}
    </div>
  );
}

function PreviewChanges({
  proposal,
  original,
  context,
  target,
}: {
  proposal: PlaybookPreview;
  original: PlaybookContent | undefined;
  context: PlaybookContext;
  target: PlaybookLocation;
}) {
  const t = useTranslations('Playbooks');
  const { content } = proposal;
  const flag = (value: boolean) => t(value ? 'on' : 'off');
  const names = (ids: string[]) =>
    ids.map((id) => context.checks?.find((item) => item.id === id)?.name ?? id).join(', ') ||
    t('none');
  const settings = (c: PlaybookContent) => ({
    bookName: c.name,
    instructions: c.instructions,
    skills:
      c.skills.map((s) => `${s.entry} · ${s.resourceHash.slice(0, 8)}`).join(', ') || t('none'),
    registeredChecks: names(c.checkIds),
    review: flag(c.independentReview),
    approval: flag(c.userApproval),
    continuations:
      c.maxContinuations === undefined
        ? t('automatic', {
            limit: t('max', {
              count: effectiveContinuationLimit(context.hasGoal ? {} : undefined, c),
            }),
          })
        : t('max', { count: c.maxContinuations }),
    investigations: flag(c.parallelInvestigation),
  });
  const next = settings(content);
  const prior = original ? settings(original) : undefined;
  const keys = Object.keys(next) as Array<keyof typeof next>;
  const changed = keys.filter((key) => prior && prior[key] !== next[key]);
  const rows = changed.length ? changed : keys;
  return (
    <div className="grid min-w-0 gap-3">
      <span className="text-caption text-muted-foreground">{t(`scope.${target.scope}`)}</span>
      {target.scope === 'repository' ? (
        <>
          <span className="break-all font-mono text-caption">{proposal.path}</span>
          <p className="m-0 text-caption text-muted-foreground">{t('sharedHint')}</p>
        </>
      ) : null}
      {proposal.alreadyPresent ? (
        <span role="status">{t('noChanges')}</span>
      ) : (
        <dl className="m-0 grid min-w-0 gap-2">
          {rows.map((key) => (
            <div key={key}>
              <dt style={{ fontVariationSettings: fontWeights.semibold }}>{t(key)}</dt>
              {prior && changed.length ? (
                <dd className="m-0 whitespace-pre-wrap break-words text-muted-foreground line-through">
                  {prior[key]}
                </dd>
              ) : null}
              <dd className="m-0 whitespace-pre-wrap break-words">{next[key]}</dd>
            </div>
          ))}
        </dl>
      )}
      {proposal.diff ? (
        <details>
          <summary className="cursor-pointer text-caption">{t('raw')}</summary>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all text-caption">
            {proposal.diff}
          </pre>
        </details>
      ) : null}
    </div>
  );
}
