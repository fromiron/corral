import type {
  GitWriteCommand,
  PullRequestBaseOption,
  PullRequestDraft,
  PullRequestView,
} from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  fontWeights,
  InputField,
  InputGroup,
  Select,
  shortTree,
  Textarea,
} from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { PullRequestCaptures, uploadable } from './PullRequestCaptures.tsx';
import { hasProofSection, useImageReason } from './pullRequestImages.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

type Workspaces = NonNullable<ReturnType<typeof useServices>['workspaces']>;
export type Opening = Extract<PullRequestView, { kind: 'none' }>['action'] &
  ('push_and_open' | 'open');

interface DialogState {
  action: Opening;
  into: { branch: string; base: string };
  base: string;
  options: readonly PullRequestBaseOption[] | null;
  controller: AbortController;
  drafting: AbortController;
  operationId: string;
  pushOperationId: string;
  draft: PullRequestDraft | null;
  title: string;
  body: string;
  edited: boolean;
  upload: boolean;
  phase: 'drafting' | 'ready' | 'pushing' | 'opening' | 'checking' | 'blocked';
  error: string | null;
  recheck: (() => void) | null;
}

const CAPTURE_ERRORS = new Set([
  'consent_changed',
  'upload_failed',
  'image_too_large',
  'capture_unavailable',
  'body_too_large',
  'pr_create_failed_after_upload',
  'upload_outcome_unknown',
]);
const LEFT_OUT = new Set(['uncommitted', 'base_differs']);
const UNREAD = new Set<PullRequestView['kind']>(['read_failed', 'gh_missing', 'gh_signed_out']);

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class PushFailed extends Error {}

export async function pushBranch(
  workspaces: Workspaces,
  sessionId: string,
  branch: string,
  operationId: string,
) {
  let operation = await (async () => workspaces.gitOperation(sessionId, operationId))().catch(
    () => null,
  );
  if (!operation) {
    const status = await workspaces.gitStatus({ kind: 'session', id: sessionId });
    if (status.target.kind !== 'session') throw new Error('no working copy');
    const { kind: _kind, ...target } = status.target;
    operation = await workspaces.gitChange(sessionId, {
      operationId,
      kind: 'push',
      target,
      expect: { head: status.head.oid, indexHash: status.indexHash },
      remote: 'origin',
      branch,
      runHooks: true,
    } as GitWriteCommand);
  }
  for (let i = 0; operation.state === 'running' && i < 240; i++) {
    await wait(500);
    operation = await workspaces.gitOperation(sessionId, operation.operationId);
  }
  window.dispatchEvent(new Event(WORKSPACE_CHANGED));
  if (operation.state !== 'succeeded')
    throw new PushFailed(
      (operation.result as { message?: string } | null)?.message ?? operation.state,
    );
}

const mono = (chunks: ReactNode) => <span className="font-mono">{chunks}</span>;
const unit = (chunks: ReactNode) => <span className="whitespace-nowrap">{chunks}</span>;
const branch = (chunks: ReactNode) => <span className="whitespace-normal font-mono">{chunks}</span>;
const parent = (chunks: ReactNode) => (
  <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
    {chunks}
  </span>
);

function Comparisons({ draft, base }: { draft: PullRequestDraft; base: string }) {
  const t = useTranslations('PullRequests.dialog');
  const inherited = draft.inheritedFromParent;
  if (!inherited) return null;
  return (
    <div data-pull-request-comparison="" className="flex flex-col gap-2">
      {inherited.commits !== 0 && draft.base === base ? (
        <p data-pull-request-inherited="" className="m-0 text-body text-warning">
          {inherited.commits === null
            ? t.rich('inheritedUnknown', {
                parent,
                mono,
                title: inherited.parentTitle,
                remoteBase: `origin/${draft.base}`,
              })
            : t.rich('inherited', {
                parent,
                count: inherited.commits,
                title: inherited.parentTitle,
              })}
        </p>
      ) : null}
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption text-muted-foreground">
        <dt>{t('compare.session')}</dt>
        <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">
          {t.rich('compare.sessionRange', {
            mono,
            unit,
            fork: shortTree(inherited.forkCommit),
            baseTree: shortTree(inherited.baseTree),
          })}
        </dd>
        <dt>{t('compare.remote')}</dt>
        <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">
          {t.rich('compare.remoteRange', {
            mono,
            unit,
            branch,
            base,
            head: draft.head.branch,
            commit: shortTree(draft.head.commit),
          })}
        </dd>
      </dl>
    </div>
  );
}

export function usePullRequestDialog(sessionId: string, onChanged: () => void) {
  const t = useTranslations('PullRequests');
  const imageReason = useImageReason();
  const { workspaces } = useServices();
  const [dialog, setDialog] = useState<DialogState | null>(null);

  const requestDraft = (
    controller: AbortController,
    drafting: AbortController,
    base: string,
    into: string,
  ) => {
    if (!workspaces) return;
    controller.signal.addEventListener('abort', () => drafting.abort(), { once: true });
    const mine = (current: DialogState | null) =>
      current?.controller === controller && current.drafting === drafting;
    workspaces
      .pullRequestDraft(
        sessionId,
        { operationId: newId('pr_draft'), ...(base === into ? {} : { base }) },
        drafting.signal,
      )
      .then(
        (draft) =>
          setDialog((current) => {
            if (!mine(current) || !current) return current;
            return {
              ...current,
              draft,
              title: current.edited ? current.title : draft.title,
              body: current.edited ? current.body : draft.body,
              upload: uploadable(draft.proofImages),
              phase: current.phase === 'drafting' ? 'ready' : current.phase,
            };
          }),
        (failure: unknown) => {
          if (drafting.signal.aborted) return;
          setDialog((current) =>
            mine(current) && current
              ? {
                  ...current,
                  phase: 'ready',
                  error: failure instanceof Error ? failure.message : String(failure),
                }
              : current,
          );
        },
      );
  };
  const begin = (
    action: Opening,
    into: { branch: string; base: string },
    options?: readonly PullRequestBaseOption[],
  ) => {
    if (!workspaces) return;
    const controller = new AbortController();
    const drafting = new AbortController();
    setDialog({
      action,
      into,
      base: into.base,
      options: options ?? null,
      controller,
      drafting,
      operationId: newId('pr'),
      pushOperationId: newId('git'),
      draft: null,
      title: '',
      body: '',
      edited: false,
      upload: false,
      phase: 'drafting',
      error: null,
      recheck: null,
    });
    requestDraft(controller, drafting, into.base, into.base);
  };
  const chooseBase = (base: string) => {
    const current = dialog;
    if (!current || base === current.base) return;
    current.drafting.abort();
    const drafting = new AbortController();
    setDialog((value) =>
      value?.controller === current.controller
        ? {
            ...value,
            base,
            drafting,
            operationId: newId('pr'),
            upload: false,
            phase: 'drafting',
            error: null,
            recheck: null,
          }
        : value,
    );
    requestDraft(current.controller, drafting, base, current.into.base);
  };
  const close = () => {
    dialog?.controller.abort();
    setDialog(null);
  };
  const submit = async () => {
    const current = dialog;
    if (!workspaces || !current?.draft || !current.title.trim()) return;
    const draft = current.draft;
    const images = draft.proofImages;
    const where = {
      repository: images?.destination?.repository ?? '',
      branch: images?.destination?.branch ?? '',
    };
    const consent =
      current.upload && hasProofSection(current.body) && images?.consentFingerprint
        ? {
            consentFingerprint: images.consentFingerprint,
            pairCaptureIds: images.eligiblePairs.map((pair): [string, string] => [
              pair.baseCaptureId,
              pair.headCaptureId,
            ]),
          }
        : null;
    const mine = (change: (value: DialogState) => DialogState) =>
      setDialog((value) => (value?.controller === current.controller ? change(value) : value));
    const step = (phase: DialogState['phase'], error: string | null = null) =>
      mine((value) => ({ ...value, phase, error, recheck: null }));
    const done = () => {
      setDialog((value) => (value?.controller === current.controller ? null : value));
      onChanged();
    };
    const settle = async (opened: boolean, absent: string) => {
      const read = await (async () => workspaces.pullRequest(sessionId, true))().catch(() => null);
      const unread = !read || UNREAD.has(read.kind);
      const here =
        (read?.kind === 'open' || read?.kind === 'none') && read.branch === draft.head.branch;
      if (here && read?.kind === 'open' && read.pr.baseRefName !== draft.base) {
        step('blocked', t('dialog.otherBase'));
        return;
      }
      if ((here && read?.kind === 'open') || (opened && !unread)) {
        done();
        return;
      }
      if (!here) {
        const recheck = () => {
          step('checking', t('dialog.checking'));
          void settle(opened, absent);
        };
        mine((value) => ({
          ...value,
          phase: 'ready',
          error: opened
            ? t('dialog.openedUnread')
            : unread
              ? t('dialog.unread')
              : t('dialog.elsewhere', { branch: draft.head.branch }),
          recheck,
        }));
        return;
      }
      step('ready', absent);
      onChanged();
    };
    let sent = false;
    try {
      if (current.action === 'push_and_open') {
        step('pushing');
        await pushBranch(workspaces, sessionId, draft.head.branch, current.pushOperationId);
      }
      step('opening');
      sent = true;
      await workspaces.openPullRequest(sessionId, {
        operationId: current.operationId,
        title: current.title.trim(),
        body: current.body,
        head: draft.head,
        base: draft.base,
        mergeBase: draft.mergeBase,
        ...(consent ? { proofImages: consent } : {}),
      });
    } catch (failure) {
      if (failure instanceof PushFailed)
        setDialog((value) =>
          value?.controller === current.controller
            ? { ...value, pushOperationId: newId('git') }
            : value,
        );
      const { code, reason } = failure as { code?: string; reason?: string };
      const uploaded = reason === 'pr_outcome_unknown_after_upload';
      if (reason && CAPTURE_ERRORS.has(reason)) {
        step('ready', t(`dialog.captures.errors.${reason}`, where));
        return;
      }
      if (reason === 'other_base') {
        step('blocked', t('dialog.otherBase'));
        return;
      }
      if (reason === 'base_moved' || reason === 'base_unavailable') {
        step(
          'ready',
          t(reason === 'base_moved' ? 'dialog.baseMoved' : 'dialog.baseUnavailable', {
            base: draft.base,
          }),
        );
        return;
      }
      if (
        uploaded ||
        (sent && (code === undefined || code === 'UNKNOWN' || code === 'REQUEST_OUTCOME_UNKNOWN'))
      ) {
        step(
          'checking',
          uploaded
            ? t('dialog.captures.errors.pr_outcome_unknown_after_upload', where)
            : t('dialog.checking'),
        );
        await settle(
          false,
          uploaded
            ? t('dialog.captures.errors.pr_not_found_after_upload', where)
            : t('dialog.unconfirmed'),
        );
        return;
      }
      step(
        'ready',
        reason && LEFT_OUT.has(reason)
          ? t(`dialog.captures.unavailable.${reason}`)
          : (imageReason(reason, where.branch) ??
              (code === 'REVISION_CONFLICT'
                ? t('dialog.moved')
                : failure instanceof Error
                  ? failure.message
                  : String(failure))),
      );
      return;
    }
    await settle(true, '');
  };

  const busy =
    dialog !== null &&
    ((dialog.phase !== 'ready' && dialog.phase !== 'drafting') || dialog.recheck !== null);
  const element = workspaces ? (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('dialog.title')}</DialogTitle>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3">
            {dialog?.options ? (
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span aria-hidden className="text-caption text-muted-foreground">
                  {t('dialog.base')}
                </span>
                <Select
                  id="pull-request-base"
                  label={t('dialog.base')}
                  value={dialog.base}
                  onValueChange={chooseBase}
                  disabled={busy}
                  className="min-w-0 max-w-full"
                  options={dialog.options.map((option) => ({
                    value: option.branch,
                    label: <span className="font-mono">{option.branch}</span>,
                    hint: option.parent
                      ? t('dialog.baseParent', { title: option.parent.title })
                      : t('dialog.baseDefault'),
                  }))}
                />
              </div>
            ) : null}
            {dialog?.draft?.inheritedFromParent ? (
              <Comparisons draft={dialog.draft} base={dialog.base} />
            ) : dialog ? (
              <p className="font-mono text-caption text-muted-foreground">
                {t('dialog.into', { head: dialog.into.branch, base: dialog.base })}
              </p>
            ) : null}
            <InputGroup className="w-full">
              <InputField
                index={0}
                label={t('dialog.titleLabel')}
                id="pull-request-title"
                name="pull-request-title"
                value={dialog?.title ?? ''}
                placeholder={dialog?.phase === 'drafting' ? t('dialog.drafting') : undefined}
                onChange={(title) =>
                  setDialog((value) => (value ? { ...value, title, edited: true } : value))
                }
                maxLength={256}
                required
              />
            </InputGroup>
            <label
              htmlFor="pull-request-body"
              className="-mb-2 px-1 text-caption text-muted-foreground"
            >
              {t('dialog.bodyLabel')}
            </label>
            <Textarea
              id="pull-request-body"
              name="pull-request-body"
              rows={10}
              value={dialog?.body ?? ''}
              placeholder={dialog?.phase === 'drafting' ? t('dialog.drafting') : undefined}
              onChange={(event) => {
                const body = event.target.value;
                setDialog((value) => (value ? { ...value, body, edited: true } : value));
              }}
            />
            <PullRequestCaptures
              images={dialog?.draft?.proofImages}
              checked={dialog?.upload ?? false}
              heading={hasProofSection(dialog?.body ?? '')}
              disabled={busy}
              imageUrl={(captureId) => workspaces.proofCaptureImageUrl(sessionId, captureId)}
              onToggle={() =>
                setDialog((value) => (value ? { ...value, upload: !value.upload } : value))
              }
            />
            {dialog?.error ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <p
                  role="alert"
                  className={cn('text-caption', dialog.recheck ? 'text-warning' : 'text-danger')}
                >
                  {dialog.error}
                </p>
                {dialog.recheck ? (
                  <Button variant="tertiary" type="button" onClick={dialog.recheck}>
                    {t('dialog.readAgain')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="tertiary" type="button" onClick={close}>
              {t('dialog.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                !dialog?.draft || dialog.draft.base !== dialog.base || !dialog.title.trim() || busy
              }
            >
              {t(dialog?.action === 'push_and_open' ? 'dialog.pushAndOpen' : 'dialog.open')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  ) : null;
  return { begin, element };
}
