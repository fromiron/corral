import type { SharedConfigStatus, SharedItem } from '@corral/contracts';
import { Badge, Button, fontWeights, TrustMark } from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import {
  conflictCode,
  failureText,
  shortHash,
  trustOf,
  useSharedConfig,
} from '../../workbench/automation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { SettingsRow, SettingsRowActions } from './SettingsRow.tsx';
import { SharedConfigReview } from './SharedConfigReview.tsx';
import {
  changeOf,
  itemCommand,
  itemKey,
  itemName,
  kindOf,
  removedItems,
  SHARED_KINDS,
  type SharedKind,
  shownItems,
} from './sharedConfigItems.ts';

const semibold = { fontVariationSettings: fontWeights.semibold };

export function SharedConfigSettings({ projectId }: { projectId: string }) {
  const t = useTranslations('SharedConfig');
  const th = useTranslations('Harness');
  const heading = useId();
  const { automation } = useServices();
  const runTask = useSettingsTask(`shared-config:${projectId}`);
  const [tick, setTick] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const opener = useRef<HTMLButtonElement>(null);
  const read = useSharedConfig(projectId, String(tick));
  const again = () => setTick((value) => value + 1);
  const status = 'value' in read ? read.value : undefined;
  if (!automation) return null;
  if (!status) {
    if (read.state !== 'failed') return null;
    return (
      <section className="flex flex-col gap-2" aria-labelledby={heading}>
        <Head id={heading} />
        <p role="alert" className="text-body text-danger">
          {t('readFailed', { message: read.message })}
        </p>
        <Button variant="secondary" className="self-start" onClick={again}>
          {t('readAgain')}
        </Button>
      </section>
    );
  }
  const trust = trustOf(status);
  if (!trust) return null;
  const work = async (action: () => Promise<string>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await runTask(action));
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
      again();
    }
  };
  const revoke = () =>
    void work(async () => {
      await automation.revokeSharedConfig(projectId);
      readWorkspaceAgain();
      return t('revoked');
    });
  const action =
    status.state === 'untrusted'
      ? { label: t('review'), run: () => setReviewing(true) }
      : status.state === 'changed'
        ? { label: t('reviewChanges'), run: () => setReviewing(true) }
        : status.state === 'unreadable'
          ? { label: t('readAgain'), run: again }
          : null;
  const line =
    notice ||
    (read.state === 'failed'
      ? t('readFailed', { message: read.message })
      : status.state === 'changed'
        ? t('changedDetail', {
            old: shortHash(status.trustedHash),
            new: shortHash(status.diskHash),
          })
        : status.state === 'unreadable'
          ? t('readFailed', { message: status.reason ?? '' })
          : '');
  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby={heading}
      aria-busy={busy || read.state === 'loading' || undefined}
      data-shared-config={status.state}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Head id={heading} />
        <code className="text-caption">.corral/</code>
        <TrustMark trust={trust} className="ms-auto" />
        {action ? (
          <Button ref={opener} variant="secondary" disabled={busy} onClick={action.run}>
            {action.label}
          </Button>
        ) : null}
      </div>
      <p role="status" className="text-body text-muted-foreground empty:hidden">
        {line}
      </p>
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      <ul aria-label={t('title')} className="settings-list divide-y divide-border overflow-hidden">
        {SHARED_KINDS.map((kind) => (
          <KindRow key={kind} kind={kind} status={status} />
        ))}
        {status.notLoaded.length ? <NotLoadedRow paths={status.notLoaded} /> : null}
      </ul>
      {status.state === 'trusted' || status.state === 'changed' ? (
        <SettingsRowActions>
          <Button variant="tertiary" size="compact" disabled={busy} onClick={again}>
            {t('checkAgain')}
          </Button>
          <Button
            variant="tertiary"
            tone="destructive"
            size="compact"
            className="ml-auto"
            disabled={busy}
            onClick={revoke}
          >
            {th('revoke')}
          </Button>
        </SettingsRowActions>
      ) : null}
      {reviewing ? (
        <SharedConfigReview
          status={status}
          returnFocus={opener}
          onClose={() => setReviewing(false)}
          onMoved={again}
          onTrust={async (expectedHash) => {
            try {
              const trusted = await runTask(() =>
                automation.trustSharedConfig(projectId, expectedHash),
              );
              setReviewing(false);
              setNotice(t('loaded', { hash: shortHash(trusted.trustedHash ?? expectedHash) }));
              readWorkspaceAgain();
              again();
              return 'trusted';
            } catch (failure) {
              if (conflictCode(failure) !== 'REVISION_CONFLICT') throw failure;
              const fresh = await automation.sharedConfig(projectId).catch(() => null);
              if (!fresh || fresh.diskHash === expectedHash) throw failure;
              return 'moved';
            }
          }}
        />
      ) : null}
    </section>
  );
}

function Head({ id }: { id: string }) {
  const t = useTranslations('SharedConfig');
  return (
    <h3 id={id} className="text-subtitle text-foreground" style={semibold}>
      {t('title')}
    </h3>
  );
}

function KindRow({ kind, status }: { kind: SharedKind; status: SharedConfigStatus }) {
  const t = useTranslations('SharedConfig');
  const [open, setOpen] = useState(false);
  const items = shownItems(status).filter((item) => kindOf(item.kind, item.path) === kind);
  const removed = removedItems(status).filter((item) => kindOf(item.kind, item.path) === kind);
  const invalid = status.invalid.filter((entry) => kindOf(entry.kind, entry.path) === kind);
  return (
    <SettingsRow
      name={t(`kinds.${kind}`)}
      meta={t('count', { count: items.length })}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      {items.length || removed.length || invalid.length ? (
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <ItemLine key={itemKey(item)} item={item} change={changeOf(status, item)} />
          ))}
          {removed.map((item) => (
            <ItemLine key={`removed:${itemKey(item)}`} item={item} change="removed" />
          ))}
          {invalid.map((entry) => (
            <li key={`invalid:${entry.path}`} className="flex min-w-0 flex-col gap-0.5">
              <span className="break-all font-mono text-caption">{entry.path}</span>
              <span className="text-caption text-danger">
                {t('change.invalid', { reason: entry.reason })}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-caption text-muted-foreground">{t('count', { count: 0 })}</p>
      )}
    </SettingsRow>
  );
}

function ItemLine({
  item,
  change,
}: {
  item: SharedItem;
  change: 'added' | 'changed' | 'removed' | null;
}) {
  const t = useTranslations('SharedConfig');
  const command = itemCommand(item);
  return (
    <li className="flex min-w-0 flex-col gap-0.5" data-shared-item={itemKey(item)}>
      <span className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="min-w-0 truncate">{itemName(item)}</span>
        <span className="break-all font-mono text-caption text-muted-foreground">{item.path}</span>
        {change ? (
          <Badge color={change === 'removed' ? 'red' : 'amber'}>{t(`change.${change}`)}</Badge>
        ) : null}
      </span>
      {command ? <code className="break-all text-caption">{command}</code> : null}
    </li>
  );
}

function NotLoadedRow({ paths }: { paths: SharedConfigStatus['notLoaded'] }) {
  const t = useTranslations('SharedConfig');
  const [open, setOpen] = useState(false);
  return (
    <SettingsRow
      name={t('notLoaded')}
      meta={t('count', { count: paths.length })}
      open={open}
      onToggle={() => setOpen(!open)}
    >
      <ul className="flex flex-col gap-1">
        {paths.map(({ path }) => (
          <li key={path} className="break-all font-mono text-caption text-muted-foreground">
            {path}
          </li>
        ))}
      </ul>
    </SettingsRow>
  );
}
