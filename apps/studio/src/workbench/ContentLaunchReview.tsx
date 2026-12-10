import { ApiError } from '@corral/client';
import type { PendingContentLaunch, SharedConfigStatus } from '@corral/contracts';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { SettingsFormDialog, SharedConfigReview } from '../pages/settings/SettingsPage.tsx';
import { useServices } from '../services.tsx';
import { commandLine } from './commandLine.ts';
import { useConversationContentReview } from './conversationPermissions.ts';

export function ContentLaunchReview({
  kind,
  sessionId,
  entryKey,
  reviewRef,
  onClose,
  onApproved,
}: {
  kind: 'check' | 'mcp';
  sessionId: string;
  entryKey: string;
  reviewRef: string;
  onClose(): void;
  onApproved(): void;
}) {
  const { automation } = useServices();
  const t = useTranslations('SharedConfig.dialog'),
    said = useTranslations('SharedConfig.launch'),
    reins = useTranslations('Reins');
  const [version, setVersion] = useState(0),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const read = useConversationContentReview(sessionId, undefined, version);
  const status: SharedConfigStatus | undefined = read.value;
  const launch: PendingContentLaunch | undefined = status?.pendingLaunches?.find(
    (row) =>
      row.reviewRef === reviewRef && row.sessionId === sessionId && row.entryKey === entryKey,
  );
  const approve = async () => {
    if (!automation || !status?.diskHash || !launch || read.state !== 'ready' || sending.current)
      return;
    sending.current = true;
    setBusy(true);
    try {
      if (launch.state !== 'approved')
        await automation.trustReviewSharedConfig(sessionId, status.diskHash, {
          reviewRef,
          decision: 'approve',
        });
      onApproved();
    } catch {
      setError(true);
      setVersion((v) => v + 1);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <SettingsFormDialog
      title={said(`${kind}.title`)}
      busy={busy}
      error={
        error || read.state === 'failed' || (read.state === 'ready' && !launch) ? said('moved') : ''
      }
      cancelLabel={t('cancel')}
      submitLabel={said(`${kind}.submit`)}
      submitDisabled={!launch || read.state !== 'ready'}
      onClose={() => {
        if (!sending.current) onClose();
      }}
      onSubmit={() => void approve()}
    >
      {launch ? (
        <dl className="grid min-w-0 gap-2 text-body">
          <div>
            <dt>{reins('command')}</dt>
            <dd className="break-all font-mono">
              {typeof launch.command === 'string' ? launch.command : commandLine(launch.command)}
            </dd>
          </div>
          <div>
            <dt>{reins('target')}</dt>
            <dd className="break-all font-mono">{launch.tree}</dd>
          </div>
          <div className="break-all text-caption text-muted-foreground">
            {t('version', { hash: launch.digest })}
          </div>
        </dl>
      ) : null}
    </SettingsFormDialog>
  );
}

export function ConversationContentReview({
  sessionId,
  onClose,
  onApproved,
}: {
  sessionId: string;
  onClose(): void;
  onApproved(): void;
}) {
  const { automation } = useServices();
  const said = useTranslations('SharedConfig.launch');
  const [version, setVersion] = useState(0);
  const read = useConversationContentReview(sessionId, undefined, version);
  if (!read.value) return null;
  return (
    <SharedConfigReview
      status={read.value}
      onClose={onClose}
      onMoved={() => setVersion((v) => v + 1)}
      onTrust={async (hash) => {
        if (!automation) throw new Error(said('moved'));
        try {
          await automation.trustReviewSharedConfig(sessionId, hash);
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === 'REVISION_CONFLICT') return 'moved';
          throw failure;
        }
        onApproved();
        return 'trusted';
      }}
    />
  );
}
