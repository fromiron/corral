import type { HarnessApi } from '@corral/client';
import type { HarnessDocumentDraft, HarnessEntryView, ManagedHook } from '@corral/contracts';
import {
  Banner,
  BannerTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  fontWeights,
  Input,
  ScrollArea,
  Select,
  Textarea,
} from '@corral/react/components';
import { type Ref, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { desktop } from '../../desktop.tsx';
import { useSettingsForm, useSettingsTask } from '../SettingsLifecycle.tsx';
import { useSkillDescription } from './skillText.ts';

const EXTENSION_TEMPLATE = `export default function (pi) {
  pi.on('session_start', async (_event, ctx) => {
    ctx.ui.notify('Ready', 'info');
  });
}
`;

const bringIntoView = (element: HTMLElement | null) =>
  element?.scrollIntoView?.({ block: 'nearest' });

export function ResourceEditor({
  api,
  kind,
  entry,
  importing = false,
  embedded = false,
  backRef,
  onClose,
  onSaved,
}: {
  api: HarnessApi;
  kind: 'skill' | 'extension';
  entry?: HarnessEntryView;
  importing?: boolean;
  embedded?: boolean;
  /** While embedded, cancel the host dialog's dismissal and forward its event here. */
  backRef?: Ref<(event?: Event) => void>;
  onClose(): void;
  onSaved(hash: string, entry?: string): void;
}) {
  const t = useTranslations('Resources'),
    h = useTranslations('Harness'),
    library = useTranslations('Library');
  const describe = useSkillDescription();
  const creatingSkill = kind === 'skill' && !entry && !importing;
  const inline = embedded && creatingSkill;
  const titleId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inline) nameInput.current?.focus();
  }, [inline]);
  const [mode, setMode] = useState(entry ? 'edit' : importing ? 'builtin' : 'new');
  const [builtin, setBuiltin] = useState('core');
  const [name, setName] = useState(entry?.name ?? '');
  const [description, setDescription] = useState(''),
    [content, setContent] = useState('');
  const [hook, setHook] = useState<ManagedHook | null>(
    kind === 'extension' && !entry ? { template: 'notify', title: '', message: '' } : null,
  );
  const [source, setSource] = useState(''),
    [packageKind, setPackageKind] = useState('npm'),
    [pin, setPin] = useState('');
  const [review, setReview] = useState<Awaited<ReturnType<HarnessApi['review']>> | null>(null);
  const [busy, setBusy] = useState(Boolean(entry)),
    [error, setError] = useState(''),
    [dirty, setDirty] = useState(false);
  const [skillId] = useState(() => `skill-${crypto.randomUUID().slice(0, 12)}`);
  const [installed, setInstalled] = useState<{ hash: string; path?: string } | null>(null);
  const alive = useRef(true),
    reviewRef = useRef(review);
  reviewRef.current = review;
  const runSettingsTask = useSettingsTask(
    `resource-editor:${kind}:${entry?.resourceHash ?? 'new'}`,
  );
  const confirmLeave = useSettingsForm({ dirty, pending: busy });
  const installing = useRef(false);
  const reviewedEntry = ['new', 'file', 'edit'].includes(mode)
    ? (entry?.entry ?? (kind === 'skill' ? 'skills/SKILL.md' : 'extensions/hook.ts'))
    : null;
  const reviewedSkill =
    kind === 'skill'
      ? review?.resource.skills.find((skill) => skill.entry === reviewedEntry)
      : null;
  useEffect(() => {
    alive.current = true;
    if (entry) {
      setBusy(true);
      void api
        .readEntry({ resourceHash: entry.resourceHash, entry: entry.entry, kind: entry.kind })
        .then(
          (value) => {
            if (alive.current) {
              setContent(value.content);
              setHook(value.hook);
            }
          },
          (e) => alive.current && setError(e.message),
        )
        .finally(() => {
          installing.current = false;
          if (alive.current) setBusy(false);
        });
    }
    return () => {
      alive.current = false;
      if (reviewRef.current && !installing.current)
        void api.cancelReview(reviewRef.current.reviewId).catch(() => {});
    };
  }, [api, entry]);
  function change(action: () => void) {
    if (review) void api.cancelReview(review.reviewId).catch(() => {});
    setReview(null);
    setError('');
    setDirty(true);
    action();
  }
  useImperativeHandle(backRef, () => close);
  async function close(event?: Event) {
    if (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229)) return;
    if (!busy && (await confirmLeave())) {
      if (installed) onSaved(installed.hash, installed.path);
      else onClose();
    }
  }
  async function reviewSource() {
    if (['local', 'pi-home', 'package', 'builtin'].includes(mode))
      return api.review(
        mode as 'local' | 'pi-home' | 'package' | 'builtin',
        mode === 'builtin'
          ? builtin
          : mode === 'package'
            ? `${packageKind}:${source.trim()}@${pin.trim()}`
            : source.trim(),
      );
    const text = creatingSkill
      ? `---\nname: ${skillId}\ndescription: ${JSON.stringify(description.trim())}\n---\n${content}`
      : content;
    const draft: HarnessDocumentDraft = {
      kind,
      name,
      content: hook ? 'generated' : text,
      ...(hook ? { hook } : {}),
      ...(entry
        ? { base: { resourceHash: entry.resourceHash, entry: entry.entry, kind: entry.kind } }
        : {}),
    };
    return api.reviewDocument(draft);
  }

  async function inspect() {
    setBusy(true);
    setError('');
    try {
      const result = await reviewSource();
      if (alive.current) setReview(result);
      else await api.cancelReview(result.reviewId);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function save() {
    if (installing.current) return;
    installing.current = true;
    setBusy(true);
    setError('');
    let result = installed;
    try {
      const saved = await runSettingsTask(async () => {
        if (!result) {
          const inspected = review ?? (await reviewSource());
          try {
            const resource = await api.install(inspected.reviewId);
            result = {
              hash: resource.hash,
              path:
                entry?.entry ??
                (kind === 'skill' ? resource.skills?.[0]?.entry : resource.extensions?.[0]) ??
                reviewedEntry ??
                undefined,
            };
          } catch (error) {
            if (!review) await api.cancelReview(inspected.reviewId).catch(() => {});
            throw error;
          }
        }
        return result;
      });
      if (alive.current) {
        setDirty(false);
        onSaved(saved.hash, saved.path);
      }
    } catch (failure) {
      if (alive.current) {
        setInstalled(result);
        setError(
          creatingSkill
            ? t('skillSaveFailed')
            : failure instanceof Error
              ? failure.message
              : h('error'),
        );
      }
    } finally {
      installing.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const title = entry
    ? t('editCopy')
    : t(creatingSkill ? 'createSkill' : importing ? 'importSkills' : 'addHook');

  function editorContent() {
    return (
      <>
        {inline ? (
          <h2
            id={titleId}
            className="text-title"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {title}
          </h2>
        ) : (
          <DialogHeader className="mb-0">
            <DialogTitle>{title}</DialogTitle>
            {creatingSkill ? null : <DialogDescription>{t('copyHint')}</DialogDescription>}
          </DialogHeader>
        )}
        <form
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
              event.preventDefault();
          }}
          className="mt-4 grid max-h-[min(70dvh,calc(100dvh-12rem))] grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            if (creatingSkill) void save();
            else if (!review) void inspect();
          }}
        >
          <fieldset disabled={busy} className="contents">
            <ScrollArea scrollFade className="-m-1 h-auto min-h-0 w-[calc(100%+0.5rem)]">
              <div className="flex flex-col gap-4 p-1">
                {!entry && !creatingSkill ? (
                  <div className="flex flex-col gap-1 text-body">
                    {t('addMethod')}
                    <Select
                      className="h-9 w-full justify-between"
                      label={t('addMethod')}
                      value={mode}
                      onValueChange={(value) =>
                        change(() => {
                          setMode(value);
                          setHook(
                            value === 'new' && kind === 'extension'
                              ? { template: 'notify', title: '', message: '' }
                              : null,
                          );
                        })
                      }
                      options={[
                        ...(kind === 'skill' ? [{ value: 'builtin', label: t('builtin') }] : []),
                        ...(kind === 'extension' ? [{ value: 'new', label: t('create') }] : []),
                        { value: 'file', label: t('importFile') },
                        { value: 'local', label: t('importFolder') },
                        { value: 'pi-home', label: h('piHome') },
                        { value: 'package', label: t('importPackage') },
                      ]}
                    />
                  </div>
                ) : null}
                {mode === 'file' ? (
                  <label className="flex flex-col gap-1 text-body">
                    {t('chooseFile')}
                    <input
                      type="file"
                      accept={kind === 'skill' ? '.md' : '.ts,.js,.mjs'}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        change(() => {
                          setName(file.name);
                          setContent('');
                        });
                        if (file.size > 65536) {
                          setError(t('sizeLimit'));
                          return;
                        }
                        setBusy(true);
                        void file
                          .arrayBuffer()
                          .then((bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes))
                          .then((text) => {
                            if (alive.current) change(() => setContent(text));
                          })
                          .catch(() => {
                            if (alive.current) setError(t('fileFailed'));
                          })
                          .finally(() => {
                            installing.current = false;
                            if (alive.current) setBusy(false);
                          });
                      }}
                    />
                    <span className="text-caption text-muted-foreground">{t('fileHint')}</span>
                  </label>
                ) : null}
                {['local', 'package'].includes(mode) ? (
                  <>
                    {mode === 'package' ? (
                      <Select
                        className="h-9 w-full justify-between"
                        label={t('packageType')}
                        value={packageKind}
                        onValueChange={(value) => change(() => setPackageKind(value))}
                        options={[
                          { value: 'npm', label: 'npm' },
                          { value: 'git', label: 'Git HTTPS' },
                        ]}
                      />
                    ) : null}
                    <label className="flex flex-col gap-1 text-body">
                      {t(mode === 'local' ? 'folderPath' : 'packageSource')}
                      <Input
                        required
                        value={source}
                        onChange={(e) => change(() => setSource(e.target.value))}
                      />
                    </label>
                    {mode === 'local' && desktop ? (
                      <Button
                        type="button"
                        variant="tertiary"
                        onClick={() => {
                          void desktop?.pickFolder().then((path) => {
                            if (path && alive.current) change(() => setSource(path));
                          });
                        }}
                      >
                        {t('chooseFolder')}
                      </Button>
                    ) : null}
                    {mode === 'package' ? (
                      <label className="flex flex-col gap-1 text-body">
                        {t(packageKind === 'npm' ? 'exactVersion' : 'exactCommit')}
                        <Input
                          required
                          value={pin}
                          onChange={(e) => change(() => setPin(e.target.value))}
                        />
                      </label>
                    ) : (
                      <p className="text-caption text-muted-foreground">{t('folderHint')}</p>
                    )}
                  </>
                ) : mode === 'builtin' ? (
                  <div className="flex flex-col gap-2 text-body">
                    <Select
                      label={t('builtin')}
                      value={builtin}
                      onValueChange={(value) => change(() => setBuiltin(value))}
                      options={['core', 'coding', 'design', 'browser'].map((value) => ({
                        value,
                        label: t(`builtinPacks.${value}`),
                      }))}
                    />
                    <p className="text-caption text-muted-foreground">{t('builtinHint')}</p>
                  </div>
                ) : mode === 'pi-home' ? (
                  <p className="text-body text-muted-foreground">
                    {h('piHomeHint', { folder: '~/.pi/agent' })}
                  </p>
                ) : (
                  <>
                    <label className="flex flex-col gap-1 text-body">
                      {t('displayName')}
                      <Input
                        ref={nameInput}
                        required
                        readOnly={Boolean(installed)}
                        maxLength={100}
                        value={name}
                        onChange={(e) => change(() => setName(e.target.value))}
                      />
                    </label>
                    {hook ? (
                      <>
                        <div className="flex flex-col gap-1 text-body">
                          {t('hookTemplate')}
                          <Select
                            className="h-9 w-full justify-between"
                            label={t('hookTemplate')}
                            value={hook.template}
                            onValueChange={(value) =>
                              change(() =>
                                setHook({ ...hook, template: value as ManagedHook['template'] }),
                              )
                            }
                            options={[
                              { value: 'notify', label: t('notifyHook') },
                              { value: 'confirm', label: t('confirmHook') },
                            ]}
                          />
                        </div>
                        <label className="flex flex-col gap-1 text-body">
                          {t('hookTitle')}
                          <Input
                            required
                            maxLength={300}
                            value={hook.title}
                            onChange={(e) =>
                              change(() => setHook({ ...hook, title: e.target.value }))
                            }
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-body">
                          {t('hookMessage')}
                          <Textarea
                            rows={4}
                            value={hook.message}
                            onChange={(e) =>
                              change(() => setHook({ ...hook, message: e.target.value }))
                            }
                          />
                        </label>
                        <p className="text-caption text-muted-foreground">{t('managedHookHint')}</p>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() =>
                            change(() => {
                              setHook(null);
                              if (!entry) setContent(EXTENSION_TEMPLATE);
                            })
                          }
                        >
                          {t('rawEdit')}
                        </Button>
                      </>
                    ) : (
                      <>
                        {mode === 'new' && kind === 'skill' ? (
                          <label className="flex flex-col gap-1 text-body">
                            {t('description')}
                            <Input
                              required
                              readOnly={Boolean(installed)}
                              value={description}
                              onChange={(e) => change(() => setDescription(e.target.value))}
                            />
                          </label>
                        ) : null}
                        <label className="flex flex-col gap-1 text-body">
                          {t(mode === 'new' && kind === 'skill' ? 'instructions' : 'sourceCode')}
                          <Textarea
                            className="[--fit:max(5.25rem,calc(100dvh-18rem))] max-h-(--fit) min-h-[min(12rem,var(--fit))] font-mono"
                            rows={10}
                            required
                            readOnly={Boolean(installed)}
                            value={content}
                            placeholder={
                              kind === 'skill' ? t('skillTemplate') : t('extensionTemplate')
                            }
                            onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: 'nearest' })}
                            onChange={(e) => change(() => setContent(e.target.value))}
                          />
                        </label>
                        {creatingSkill ? null : (
                          <p className="text-caption text-muted-foreground">{t('rawHint')}</p>
                        )}
                      </>
                    )}
                  </>
                )}
                {kind === 'extension' ? (
                  <Banner status="warning" role="note">
                    <BannerTitle>{h('nativeWarning')}</BannerTitle>
                  </Banner>
                ) : null}
                {review ? (
                  <section
                    ref={bringIntoView}
                    className="rounded-lg bg-background p-3 text-body"
                    aria-label={h('review')}
                  >
                    <p style={{ fontVariationSettings: fontWeights.semibold }}>
                      {t('reviewReady')}
                    </p>
                    <ul className="mt-2 list-outside list-disc pl-5">
                      {review.resource.skills.map((skill) => (
                        <li key={skill.entry}>
                          {skill.entry === reviewedEntry ? name.trim() : skill.name} —{' '}
                          {describe(review.resource.hash, skill.entry, skill.description)}
                        </li>
                      ))}
                      {review.resource.extensions.map((path) => (
                        <li key={path}>{path === reviewedEntry ? name.trim() : path}</li>
                      ))}
                    </ul>
                    <details className="mt-2">
                      <summary>{h('files', { count: review.resource.files.length })}</summary>
                      {reviewedSkill && reviewedSkill.name !== name.trim() ? (
                        <p className="mt-1 text-caption text-muted-foreground">
                          {t('internalSkillName')}:{' '}
                          <code className="select-text break-all">{reviewedSkill.name}</code>
                        </p>
                      ) : null}
                      <ul className="max-h-32 overflow-auto text-caption">
                        {review.resource.files.map((file) => (
                          <li key={file.path}>
                            {file.path} · {file.bytes} B
                          </li>
                        ))}
                      </ul>
                    </details>
                  </section>
                ) : null}
              </div>
            </ScrollArea>
            {error ? (
              <p role="alert" className="pt-4 text-body text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter className="mt-4 flex-wrap">
              <Button type="button" variant="ghost" onClick={() => void close()}>
                {inline ? library('back') : t('cancel')}
              </Button>
              {creatingSkill ? (
                <Button type="submit">{t('save')}</Button>
              ) : review ? (
                <Button type="button" onClick={() => void save()}>
                  {t('saveLibrary')}
                </Button>
              ) : (
                <Button type="submit">{busy ? h('busy') : h('review')}</Button>
              )}
            </DialogFooter>
          </fieldset>
        </form>
      </>
    );
  }

  if (inline) return <section aria-labelledby={titleId}>{editorContent()}</section>;
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (!open) {
          details.cancel();
          void close(details.event);
        }
      }}
    >
      <DialogContent className="max-w-3xl p-6" showCloseButton={false}>
        {editorContent()}
      </DialogContent>
    </Dialog>
  );
}
