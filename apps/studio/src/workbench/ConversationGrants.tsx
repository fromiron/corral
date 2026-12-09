import { Button, Dialog, DialogContent, DialogTitle, useToolName } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import type { useConversationGrants } from './conversationPermission.ts';
import { useSessionAge } from './useSessionAge.ts';

export function ConversationGrantsDialog({
  open,
  onOpenChange,
  store,
  runNumber,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  store: ReturnType<typeof useConversationGrants>;
  runNumber: (runId: string) => number;
}) {
  const t = useTranslations('Grants');
  const tw = useTranslations('Workbench');
  const ta = useTranslations('Approvals');
  const toolName = useToolName();
  const age = useSessionAge();
  const { grants, unread, refused, revoking } = store;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-w-lg flex-col gap-4 p-6" aria-busy={!grants && !unread}>
        <DialogTitle>{t('title')}</DialogTitle>
        {unread ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert">{t('unread')}</p>
            <Button variant="secondary" size="compact" onClick={() => void store.load()}>
              {t('reload')}
            </Button>
          </div>
        ) : grants?.length === 0 ? (
          <p role="status">{t('empty')}</p>
        ) : grants ? (
          <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
            {grants.map((grant) => {
              const key = store.keyOf(grant);
              const tool =
                grant.target.tool === 'run_command'
                  ? ta('toolSummary.runCommand')
                  : toolName(grant.target.tool);
              const what = `${tool} · ${grant.target.name ?? t(`where.${grant.target.kind}`)}`;
              const number = runNumber(grant.originRunId);
              const refusal = refused[key];
              return (
                <li key={key} data-grant={key} className="flex flex-col gap-1 py-1.5">
                  <div className="flex items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="break-words" dir="auto">
                        {what}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {[age(grant.grantedAt), number ? tw('runNumber', { number }) : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <Button
                      variant="tertiary"
                      size="compact"
                      disabled={revoking !== null}
                      aria-label={t('revokeNamed', { what })}
                      onClick={() => void store.revoke(grant)}
                    >
                      {t('revoke')}
                    </Button>
                  </div>
                  {refusal ? (
                    <p role="alert" className="text-caption text-destructive">
                      {t(`refused.${refusal}`)}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
