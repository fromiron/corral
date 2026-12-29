import type { DecisionProvider, ModelConfig } from '@corral/client';
import { Button, fontWeights } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useMeetingJudge } from '../../workbench/MeetingJudgeField.tsx';
import { useModelSettingsRefresh } from '../../workbench/modelSettings.tsx';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { DecisionConnectionDialog } from './AddConnectionDialog.tsx';
import { ApiKeyInput, DecisionAccountInput } from './ApiKeyInput.tsx';

export function MeetingJudgeSettings({
  config,
  catalogVersion,
}: {
  config: ModelConfig;
  catalogVersion: number;
}) {
  const { models } = useServices();
  const t = useTranslations('Meetings.judge');
  const section = useTranslations('Models.parts');
  const refresh = useModelSettingsRefresh();
  const [adding, setAdding] = useState(false);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const saving = state === 'saving';
  const { field, dirty, ready, judge } = useMeetingJudge(
    true,
    saving,
    config.newMeetingJudge,
    String(catalogVersion),
  );
  const save = async () => {
    if (!models || !ready || saving) return false;
    setState('saving');
    try {
      await models.setNewMeetingJudge(judge ?? null, config.revision);
      await refresh();
      setState('saved');
      return true;
    } catch {
      await refresh().catch(() => {});
      setState('failed');
      return false;
    }
  };
  useSettingsForm({ dirty, pending: saving, save });
  return (
    <SettingsGroup title={section('meetingJudge')}>
      <div className="flex flex-col gap-2 px-4 py-3">
        <p className="text-body text-muted-foreground">{t('defaultHint')}</p>
        {field}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {state === 'failed' ? (
            <p role="alert" className="text-caption text-destructive">
              {t('defaultFailed')}
            </p>
          ) : null}
          {state === 'saved' && !dirty ? (
            <p role="status" className="text-caption text-muted-foreground">
              {t('defaultSaved')}
            </p>
          ) : null}
          <Button
            type="button"
            size="compact"
            disabled={!dirty || !ready || saving}
            onClick={() => void save()}
          >
            {t('defaultSave')}
          </Button>
        </div>
        {config.decisionProviders?.length ? (
          <div className="mt-1 grid gap-2 border-t border-border-subtle pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
                {t('keys')}
              </h3>
              <Button
                type="button"
                size="compact"
                variant="tertiary"
                onClick={() => setAdding(true)}
              >
                {t('addProvider')}
              </Button>
            </div>
            <p className="m-0 text-caption text-muted-foreground">{t('keysHint')}</p>
            {config.decisionProviders
              .filter((item) => item.dedicated || item.shared)
              .map((item) => (
                <DecisionKeyRow key={item.provider} item={item} />
              ))}
            {adding ? (
              <DecisionConnectionDialog
                providers={config.decisionProviders}
                onClose={() => setAdding(false)}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsGroup>
  );
}

function DecisionKeyRow({ item }: { item: DecisionProvider }) {
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  const runTask = useSettingsTask(`decision-key:${item.provider}`);
  const t = useTranslations('Meetings.judge');
  const [action, setAction] = useState<'edit' | 'move' | 'remove' | null>(null);
  const [key, setKey] = useState('');
  const [accountId, setAccountId] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useSettingsForm({ dirty: !!(key || accountId), pending: busy });
  const cancel = () => {
    setKey('');
    setAccountId('');
    setAction(null);
    setFailed(false);
  };
  const submit = async () => {
    if (!models || !action || busy || (action === 'edit' && !key.trim())) return;
    setBusy(true);
    setFailed(false);
    const change =
      action === 'edit'
        ? { key: key.trim(), ...(accountId.trim() ? { accountId: accountId.trim() } : {}) }
        : action === 'move'
          ? { move: true as const }
          : null;
    setKey('');
    setAccountId('');
    try {
      await runTask(() => models.setDecisionKey(item.provider, change));
      setAction(null);
    } catch {
      setFailed(true);
    } finally {
      await refresh().catch(() => setFailed(true));
      setBusy(false);
    }
  };
  return (
    <form
      aria-label={t('keyFor', { name: item.name })}
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 text-body wrap-anywhere">{item.name}</span>
        <span className="mr-auto text-caption text-muted-foreground">
          {t(item.dedicated ? 'dedicatedKey' : 'sharedKey')}
        </span>
        {!action ? (
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            {!item.dedicated && item.canMove ? (
              <Button
                type="button"
                variant="tertiary"
                size="compact"
                disabled={busy}
                onClick={() => setAction('move')}
              >
                {t('moveKey')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="tertiary"
              size="compact"
              disabled={busy}
              onClick={() => setAction('edit')}
            >
              {t(item.dedicated ? 'replaceKey' : 'addKey')}
            </Button>
            {item.dedicated ? (
              <Button
                type="button"
                variant="ghost"
                size="compact"
                disabled={busy}
                onClick={() => setAction('remove')}
              >
                {t('removeKey')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {action ? (
        <>
          {action === 'edit' ? (
            <>
              {item.provider === 'cloudflare-workers-ai' ? (
                <DecisionAccountInput value={accountId} disabled={busy} onChange={setAccountId} />
              ) : null}
              <ApiKeyInput kitLabel value={key} disabled={busy} onChange={setKey} />
            </>
          ) : (
            <p className="m-0 text-caption text-warning">
              {t(action === 'move' ? 'moveHint' : item.shared ? 'removeSharedHint' : 'removeHint', {
                name: item.name,
              })}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="compact" variant="ghost" disabled={busy} onClick={cancel}>
              {t('cancelKey')}
            </Button>
            <Button
              type="submit"
              size="compact"
              loading={busy}
              disabled={action === 'edit' && !key.trim()}
            >
              {t(
                action === 'edit'
                  ? 'saveKey'
                  : action === 'move'
                    ? 'confirmMove'
                    : 'confirmRemoval',
              )}
            </Button>
          </div>
        </>
      ) : null}
      {failed ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {t('keyFailed')}
        </p>
      ) : null}
    </form>
  );
}
