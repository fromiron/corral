import type { ProjectMcpAddReceipt, ProjectMcpRoleChange } from '@corral/contracts';
import { Button, CopyTextButton } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { roleKey } from './mcpAddInput.ts';
import { useMcpRoles } from './ProjectMcpAdd.tsx';

function Reference({ value, label }: { value: string; label: string }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-caption text-muted-foreground">
      <code className="max-w-44 truncate" title={value}>
        {value}
      </code>
      <CopyTextButton text={value} code label={label} />
    </span>
  );
}
function Policy({ change }: { change: ProjectMcpRoleChange }) {
  const h = useTranslations('Harness'),
    t = useTranslations('ProjectMcpAdd');
  return (
    <>
      {change.policyBefore !== change.policyAfter ? (
        <span>
          {h(change.policyBefore)} → {h(change.policyAfter)}
        </span>
      ) : null}
      {change.reason ? <span>{t('block.' + change.reason)}</span> : null}
    </>
  );
}
export function McpAddRecord({
  projectId,
  receipts,
  current,
  busy,
  onRecover,
}: {
  projectId: string;
  receipts: ProjectMcpAddReceipt[];
  current: ProjectMcpAddReceipt | null;
  busy: boolean;
  onRecover(receipt: ProjectMcpAddReceipt): void;
}) {
  const t = useTranslations('ProjectMcpAdd');
  const roles = useMcpRoles(projectId);
  const binding = (ref: ProjectMcpAddReceipt['projectDefault']['binding']) =>
    ref ? ref.profileId + ' · r' + ref.revision : t('noDefault');
  return (
    <section className="flex min-w-0 flex-col gap-2">
      {current ? (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">{t(current.state === 'usable' ? 'ready' : 'saved')}</span>
          {current.reason ? (
            <>
              <span className="text-caption text-muted-foreground">
                {t('reason.' + current.reason)}
              </span>
              <Button
                size="compact"
                variant="tertiary"
                disabled={busy}
                onClick={() => onRecover(current)}
              >
                {t('action.' + current.reason)}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
      <details>
        <summary className="cursor-pointer text-body">{t('record')}</summary>
        <ol className="divide-y divide-border">
          {receipts.map((receipt) => (
            <li key={receipt.commandId} className="flex min-w-0 flex-col gap-2 py-2 text-body">
              <div className="flex flex-wrap items-center gap-2">
                <span>{t(receipt.registration.created ? 'enabled' : 'applied')}</span>
                {receipt.workspace === 'working_copy' || receipt.workspace === 'direct_folder' ? (
                  <span className="text-caption">{t(receipt.workspace)}</span>
                ) : null}
                {receipt.commandId !== current?.commandId ? (
                  <span className="text-caption">
                    {t(receipt.reason ? 'pastSaved' : 'pastReady')}
                  </span>
                ) : null}
                <Reference
                  value={'r' + receipt.registration.configRevision}
                  label={t('copyRevision')}
                />
                <Reference value={receipt.registration.digest} label={t('copyDigest')} />
                <Reference value={receipt.registration.reviewRef} label={t('copyReview')} />
              </div>
              {receipt.roles.map((row) => (
                <div key={roleKey(row.target)} className="flex flex-wrap items-center gap-2">
                  <span>{roles.name(row.target)}</span>
                  <Policy change={row} />
                  <span className="break-all text-caption">
                    {row.grantedTools.length ? row.grantedTools.join(', ') : t('noGrants')}
                  </span>
                  {row.binding ? (
                    <Reference
                      value={binding(row.previousBinding) + ' → ' + binding(row.binding)}
                      label={t('copyRevision')}
                    />
                  ) : null}
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <span>{t('default')}</span>
                <Reference
                  value={
                    binding(receipt.previousDefault.binding) +
                    ' → ' +
                    binding(receipt.projectDefault.binding)
                  }
                  label={t('copyRevision')}
                />
              </div>
              {receipt.discovery.contentEvidence ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span>{t('reviewed')}</span>
                  <Reference
                    value={receipt.discovery.contentEvidence.digest}
                    label={t('copyDigest')}
                  />
                  <Reference
                    value={receipt.discovery.contentEvidence.reviewRef}
                    label={t('copyReview')}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
