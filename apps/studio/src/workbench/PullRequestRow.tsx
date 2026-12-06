import type { GitWriteCommand, PullRequestDraft, PullRequestView } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  InputField,
  InputGroup,
  Textarea,
} from '@corral/react/components';
import { ExternalLink, GitPullRequest } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { PullRequestCaptures, uploadable } from './PullRequestCaptures.tsx';
import { hasProofSection, useImageReason } from './pullRequestImages.ts';
import { WORKSPACE_CHANGED } from './workspaceEvents.ts';

type Workspaces = NonNullable<ReturnType<typeof useServices>['workspaces']>;
type Opening = Extract<PullRequestView, { kind: 'none' }>['action'] & ('push_and_open' | 'open');

interface DialogState {
  action: Opening;
  controller: AbortController;
  operationId: string;
  pushOperationId: string;
  draft: PullRequestDraft | null;
  title: string;
  body: string;
  edited: boolean;
  upload: boolean;
  phase: 'drafting' | 'ready' | 'pushing' | 'opening' | 'checking';
  error: string | null;
}

const CAPTURE_ERRORS = new Set([
  'consent_changed',
  'upload_failed',
  'image_too_large',
  'capture_unavailable',
  'body_too_large',
  'pr_create_failed_after_upload',
]);

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class PushFailed extends Error {}

async function pushBranch(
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

export function PullRequestRow({
  sessionId,
  view,
  onSync,
  onChanged,
}: {
  sessionId: string;
  view: PullRequestView | null;
  onSync(): void;
  onChanged(): void;
}) {
  const t = useTranslations('PullRequests');
  const imageReason = useImageReason();
  const { workspaces } = useServices();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [pushing, setPushing] = useState(false);
  const [pushOperation, setPushOperation] = useState(() => newId('git'));
  if (!view || view.kind === 'hidden' || !workspaces) return null;

  const begin = (action: Opening) => {
    const controller = new AbortController();
    const operationId = newId('pr');
    setDialog({
      action,
      controller,
      operationId,
      pushOperationId: newId('git'),
      draft: null,
      title: '',
      body: '',
      edited: false,
      upload: false,
      phase: 'drafting',
      error: null,
    });
    const mine = (current: DialogState | null) => current?.controller === controller;
    workspaces
      .pullRequestDraft(sessionId, { operationId: newId('pr_draft') }, controller.signal)
      .then(
        (draft) =>
          setDialog((current) => {
            if (!mine(current) || !current) return current;
            const body = current.edited ? current.body : draft.body;
            return {
              ...current,
              draft,
              title: current.edited ? current.title : draft.title,
              body,
              upload: uploadable(draft.proofImages) && hasProofSection(body),
              phase: current.phase === 'drafting' ? 'ready' : current.phase,
            };
          }),
        (failure: unknown) => {
          if (controller.signal.aborted) return;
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
  const close = () => {
    dialog?.controller.abort();
    setDialog(null);
  };
  const submit = async () => {
    const current = dialog;
    if (!current?.draft || !current.title.trim()) return;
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
    const step = (phase: DialogState['phase'], error: string | null = null) =>
      setDialog((value) =>
        value?.controller === current.controller ? { ...value, phase, error } : value,
      );
    try {
      if (current.action === 'push_and_open') {
        step('pushing');
        await pushBranch(workspaces, sessionId, draft.head.branch, current.pushOperationId);
      }
      step('opening');
      await workspaces.openPullRequest(sessionId, {
        operationId: current.operationId,
        title: current.title.trim(),
        body: current.body,
        head: draft.head,
        ...(consent ? { proofImages: consent } : {}),
      });
      setDialog(null);
      onChanged();
    } catch (failure) {
      if (failure instanceof PushFailed)
        setDialog((value) =>
          value?.controller === current.controller
            ? { ...value, pushOperationId: newId('git') }
            : value,
        );
      const { code, reason } = failure as { code?: string; reason?: string };
      if (reason === 'pr_outcome_unknown_after_upload') {
        step('checking', t('dialog.captures.errors.pr_outcome_unknown_after_upload', where));
        onChanged();
        return;
      }
      if (code === 'REQUEST_OUTCOME_UNKNOWN') {
        step('checking', t('dialog.checking'));
        onChanged();
        return;
      }
      step(
        'ready',
        reason && CAPTURE_ERRORS.has(reason)
          ? t(`dialog.captures.errors.${reason}`, where)
          : (imageReason(reason, where.branch) ??
              (code === 'REVISION_CONFLICT'
                ? t('dialog.moved')
                : failure instanceof Error
                  ? failure.message
                  : String(failure))),
      );
    }
  };
  const push = async () => {
    if (view.kind !== 'open' || pushing) return;
    setPushing(true);
    try {
      await pushBranch(workspaces, sessionId, view.branch, pushOperation);
      setPushOperation(newId('git'));
    } catch (failure) {
      if (failure instanceof PushFailed) setPushOperation(newId('git'));
    } finally {
      setPushing(false);
      onChanged();
    }
  };

  const summary = view.kind === 'open' ? view.pr : view.kind === 'none' ? view.previous : null;
  const busy = dialog !== null && dialog.phase !== 'ready' && dialog.phase !== 'drafting';
  return (
    <div
      data-pull-request-row=""
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-caption text-muted-foreground"
    >
      {view.kind === 'gh_missing' ? t('ghMissing') : null}
      {view.kind === 'gh_signed_out' ? t('ghSignedOut', { command: 'gh auth login' }) : null}
      {view.kind === 'read_failed' ? (
        <>
          <span>{t('readFailed')}</span>
          <Button variant="ghost" onClick={onChanged}>
            {t('retry')}
          </Button>
        </>
      ) : null}
      {summary ? (
        <>
          <span className="inline-flex items-center gap-1.5 text-foreground">
            <GitPullRequest size={14} aria-hidden className="shrink-0" />
            {t('number', { number: summary.number })}
          </span>
          <span>
            {t(
              summary.isDraft && summary.state === 'open'
                ? 'state.draft'
                : `state.${summary.state}`,
            )}
          </span>
          {summary.state === 'open' && summary.checks ? (
            <span className={summary.checks.failed ? 'text-danger' : undefined}>
              {summary.checks.failed
                ? t('checksFailed', { count: summary.checks.failed })
                : summary.checks.pending
                  ? t('checksPending')
                  : t('checksPassed')}
            </span>
          ) : null}
          {summary.state === 'open' && summary.review ? (
            <span>{t(`review.${summary.review}`)}</span>
          ) : null}
          {summary.state === 'open' && summary.conflicting ? (
            <span className="text-danger">{t('conflicting')}</span>
          ) : null}
        </>
      ) : null}
      {view.kind === 'open' && view.push ? (
        <Button variant="tertiary" disabled={pushing} onClick={() => void push()}>
          {t('push')}
        </Button>
      ) : null}
      {view.kind === 'none' && view.action === 'sync' ? (
        <Button variant="tertiary" onClick={onSync}>
          {t('sync')}
        </Button>
      ) : null}
      {view.kind === 'none' && (view.action === 'push_and_open' || view.action === 'open') ? (
        <Button variant="tertiary" onClick={() => begin(view.action as Opening)}>
          {t(view.action === 'push_and_open' ? 'pushAndOpen' : 'open')}
        </Button>
      ) : null}
      {summary ? (
        <a
          href={summary.url}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto inline-flex items-center gap-1 hover:text-foreground"
        >
          {t('viewOnGitHub')}
          <ExternalLink size={12} aria-hidden />
        </a>
      ) : null}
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
              {view.kind === 'none' ? (
                <p className="font-mono text-caption text-muted-foreground">
                  {t('dialog.into', { head: view.branch, base: view.base })}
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
                  setDialog((value) =>
                    value
                      ? {
                          ...value,
                          body,
                          edited: true,
                          upload: value.upload && hasProofSection(body),
                        }
                      : value,
                  );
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
                <p role="alert" className="text-caption text-danger">
                  {dialog.error}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button variant="tertiary" type="button" onClick={close}>
                {t('dialog.cancel')}
              </Button>
              <Button type="submit" disabled={!dialog?.draft || !dialog.title.trim() || busy}>
                {t(dialog?.action === 'push_and_open' ? 'dialog.pushAndOpen' : 'dialog.open')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
