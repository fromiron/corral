import type { PendingContentLaunch, SharedConfigStatus } from '@corral/contracts';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { SettingsFormDialog } from '../../pages/settings/SettingsPage.tsx';
import { useServices } from '../../services.tsx';
import { commandLine } from '../commandLine.ts';
import { useConversationContentReview } from '../conversationPermissions.ts';

export function McpContentReview({
  sessionId,
  serverId,
  reviewRef,
  onClose,
  onApproved,
}: {
  sessionId: string;
  serverId: string;
  reviewRef: string;
  onClose(): void;
  onApproved(): void;
}) {
  const { automation } = useServices();
  const t = useTranslations('SharedConfig.dialog'),
    reins = useTranslations('Reins');
  const [version, setVersion] = useState(0),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const read = useConversationContentReview(sessionId, undefined, version);
  const status: SharedConfigStatus | undefined = read.value;
  const launch: PendingContentLaunch | undefined = status?.pendingLaunches?.find(
    (row) =>
      row.reviewRef === reviewRef &&
      row.sessionId === sessionId &&
      row.entryKey === 'mcp:' + serverId,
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
      title={t('title')}
      busy={busy}
      error={
        error || read.state === 'failed' || (read.state === 'ready' && !launch) ? t('moved') : ''
      }
      cancelLabel={t('cancel')}
      submitLabel={t('trust')}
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
            {t('version', { hash: launch.digest })} ·{' '}
            {'operationId' in launch.owner ? launch.owner.operationId : launch.owner.effectId}
          </div>
        </dl>
      ) : null}
    </SettingsFormDialog>
  );
}
