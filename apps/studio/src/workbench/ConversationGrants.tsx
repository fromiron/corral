import type { ConversationGrant } from '@corral/contracts';
import { Button, Dialog, DialogContent, DialogTitle, useToolName } from '@corral/react/components';
import type { RefObject } from 'react';
import { useTranslations } from 'use-intl';
import type { useGrantList } from './conversationPermission.ts';
import { useSessionAge } from './useSessionAge.ts';

export function ConversationGrantsDialog({
  open,
  onOpenChange,
  returnTo,
  store,
  runNumber,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnTo?: RefObject<HTMLElement | null>;
  store: ReturnType<typeof useGrantList>;
  runNumber: (runId: string) => number;
}) {
  const t = useTranslations('Grants');
  const tw = useTranslations('Workbench');
  const ta = useTranslations('Approvals');
  const toolName = useToolName();
  const age = useSessionAge();
  const { grants, unread, refused, revoking } = store;
  const withdraw = async (grant: ConversationGrant, pressed: HTMLElement) => {
    const row = pressed.closest('li');
    const beside = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector(
      'button',
    );
    const close = pressed.closest('[role="dialog"]')?.querySelector<HTMLElement>(':scope > button');
    if (await store.revoke(grant)) (beside ?? close)?.focus();
    else pressed.focus();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-w-lg flex-col gap-4 p-6"
        aria-busy={!grants && !unread}
        {...(returnTo ? { finalFocus: returnTo } : {})}
      >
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
              const named = grant.summary !== grant.target.tool;
              const what = named ? grant.summary : tool;
              const where =
                grant.target.name && grant.target.name !== grant.summary
                  ? grant.target.name
                  : t(`where.${grant.target.kind}`);
              const number = runNumber(grant.originRunId);
              const refusal = refused[key];
              return (
                <li key={key} data-grant={key} className="flex flex-col gap-1 py-1.5">
                  <div className="flex items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span
                        className={
                          named && grant.target.tool === 'run_command'
                            ? 'break-words font-mono text-caption'
                            : 'break-words'
                        }
                        dir="auto"
                      >
                        {what}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {[
                          named ? tool : null,
                          where,
                          age(grant.grantedAt),
                          number ? tw('runNumber', { number }) : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                    <Button
                      variant="tertiary"
                      size="compact"
                      loading={revoking === key}
                      disabled={revoking !== null}
                      aria-label={t('revokeNamed', { what })}
                      onClick={(event) => void withdraw(grant, event.currentTarget)}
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
