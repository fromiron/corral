import type { ModelProfileView } from '@corral/client';
import type { ModelChoice } from '@corral/contracts';
import { Button, Switch } from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AutoModelMenu } from '../../workbench/AutoModelMenu.tsx';
import { useAssistant } from '../../workbench/assistant.ts';
import { useExternalAgents } from '../../workbench/automation.ts';
import { NO_MODEL } from '../../workbench/implicitChoice.ts';
import { modelChoiceFor } from '../../workbench/modelChoice.ts';
import { useNewConversationDefault } from '../../workbench/newConversationDefault.ts';
import { changePreferences, usePreferences } from '../../workbench/preferences.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { type ProfileInfo, useModelProfiles } from '../../workbench/useModels.ts';

export function ModelRoles({ profiles: listed }: { profiles: ModelProfileView[] }) {
  const t = useTranslations('Models.roles');
  const ts = useTranslations('Sessions');
  const tc = useTranslations('Composer.models');
  const profiles = useModelProfiles();
  const agents = useExternalAgents().value?.agents ?? [];
  const { newAdvisor } = usePreferences();
  const { client, profile: assistant, reload } = useAssistant();
  const run = useSettingsTask('assistant-model');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const standing = useNewConversationDefault();
  const saveStanding = useSettingsTask('new-conversation-model');
  const [standingState, setStandingState] = useState<'idle' | 'saving' | 'failed'>('idle');
  if (!profiles || (!listed.length && !agents.length)) return null;
  const inherited =
    standing.state === 'ready' ? modelChoiceFor(standing.choice, profiles) : NO_MODEL;
  const assistantModel = async (model: ModelChoice) => {
    if (!client || !assistant) return;
    setSaving(true);
    setFailed(false);
    const { revision, updatedAt: _, ...draft } = assistant;
    try {
      await run(() => client.save({ expectedRevision: revision, draft: { ...draft, model } }));
    } catch {
      setFailed(true);
    }
    await reload();
    setSaving(false);
  };
  const standingModel = async (model: ModelChoice) => {
    setStandingState('saving');
    try {
      await saveStanding(() => standing.save(model));
      setStandingState('idle');
    } catch {
      setStandingState('failed');
    }
  };
  return (
    <SettingsGroup title={t('title')}>
      <Role
        name={t('new')}
        problem={
          standing.state === 'failed' ? (
            <>
              {tc('defaultFailed')}{' '}
              <Button variant="tertiary" size="compact" onClick={() => void standing.reload()}>
                {ts('retry')}
              </Button>
            </>
          ) : standingState === 'failed' ? (
            t('failed')
          ) : null
        }
      >
        <RoleModel
          label={t('new')}
          value={inherited}
          profiles={profiles}
          agents={agents}
          readOnly
          disabled={standing.state !== 'ready' || standingState === 'saving'}
          onChange={(model) => void standingModel(model)}
        />
      </Role>
      {assistant ? (
        <Role name={assistant.name} problem={failed ? t('failed') : null}>
          <RoleModel
            label={assistant.name}
            value={assistant.model ?? inherited}
            profiles={profiles}
            agents={agents}
            readOnly
            disabled={saving}
            onChange={(model) => void assistantModel(model)}
          />
        </Role>
      ) : null}
      <Role name={t('advisor')}>
        {newAdvisor ? (
          <RoleModel
            label={t('advisorModel')}
            value={{ modelProfile: newAdvisor }}
            profiles={profiles}
            plain
            onChange={(model) => changePreferences({ newAdvisor: model.modelProfile })}
          />
        ) : null}
        <Switch
          label={t('advisor')}
          className="-mr-3 [&>span:last-child]:sr-only"
          checked={Boolean(newAdvisor)}
          onToggle={() =>
            changePreferences({
              newAdvisor: newAdvisor ? null : modelChoiceFor(null, profiles).modelProfile,
            })
          }
        />
      </Role>
    </SettingsGroup>
  );
}

function Role({
  name,
  problem = null,
  children,
}: {
  name: string;
  problem?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="settings-row">
      <div className="shrink-0">
        <h3>{name}</h3>
        {problem ? (
          <div role="alert" className="text-destructive">
            {problem}
          </div>
        ) : null}
      </div>
      <div className="flex w-full min-w-0 items-center justify-end gap-2 has-[>[role=switch]:only-child]:w-auto sm:max-w-96">
        {children}
      </div>
    </div>
  );
}

function RoleModel({
  label,
  value,
  profiles,
  agents,
  plain = false,
  readOnly = false,
  disabled = false,
  onChange,
}: {
  label: string;
  value: ModelChoice;
  profiles: ProfileInfo[];
  agents?: Parameters<typeof AutoModelMenu>[0]['agents'];
  plain?: boolean;
  readOnly?: boolean;
  disabled?: boolean;
  onChange: (model: ModelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AutoModelMenu
      field={{ kind: 'compare', label }}
      value={value}
      profiles={profiles}
      {...(agents ? { agents } : {})}
      showReasoning={!plain}
      readOnly={readOnly}
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
      onChange={onChange}
    />
  );
}
