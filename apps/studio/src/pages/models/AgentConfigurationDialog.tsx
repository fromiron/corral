import { type ExternalAgentView, UpdateExternalAgent } from '@corral/contracts';
import { Button, InputField, InputGroup, Select, Textarea } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useObservedWords } from '../../workbench/externalModelOptions.ts';
import { useSettingsForm } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { SettingsFormDialog } from '../settings/SettingsPage.tsx';

type EnvironmentKind = 'set' | 'unset';
type EnvironmentRow = {
  id: number;
  name: string;
  kind: EnvironmentKind;
  value: string;
  previous?: EnvironmentKind;
};

export function AgentConfigurationDialog({
  agent,
  onClose,
  onSubmit,
}: {
  agent: ExternalAgentView;
  onClose: () => void;
  onSubmit: (patch: UpdateExternalAgent) => Promise<void>;
}) {
  const t = useTranslations('ExternalAgents');
  const { protocol: observedProtocol } = useObservedWords()(agent);
  const actions = useTranslations('ProfileEditor');
  const ts = useTranslations('SettingsDialog');
  const protocolInput = useId();
  const modelsInput = useId();
  const [initialRows] = useState(() =>
    (agent.environment ?? []).map<EnvironmentRow>((entry, id) => ({
      ...entry,
      id,
      value: '',
      previous: entry.kind,
    })),
  );
  const nextId = useRef(initialRows.length);
  const [rows, setRows] = useState(initialRows);
  const initialProtocol = agent.protocolPreference ?? 'auto';
  const [protocol, setProtocol] = useState(initialProtocol);
  const initialModels = (agent.customModels ?? []).join('\n');
  const [modelText, setModelText] = useState(initialModels);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirtyRows = JSON.stringify(rows) !== JSON.stringify(initialRows);
  const dirtyModels = modelText !== initialModels;
  const dirtyProtocol = protocol !== initialProtocol;
  const dirty = dirtyRows || dirtyModels || dirtyProtocol;
  const confirmLeave = useSettingsForm({ dirty, pending: busy });

  const changeRow = (id: number, patch: Partial<EnvironmentRow>) =>
    setRows((all) => all.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const addRow = () => {
    const id = nextId.current++;
    setRows((all) => [...all, { id, name: '', kind: 'set', value: '' }]);
  };
  const patch = UpdateExternalAgent.safeParse({
    ...(dirtyProtocol ? { protocolPreference: protocol } : {}),
    ...(dirtyRows
      ? {
          environment: rows.map(({ name, kind, value, previous }) => ({
            name: name.trim(),
            ...(kind === 'unset' ? { value: null } : previous === 'set' && !value ? {} : { value }),
          })),
        }
      : {}),
    ...(dirtyModels
      ? {
          customModels: [
            ...new Set(
              modelText
                .split('\n')
                .map((model) => model.trim())
                .filter(Boolean),
            ),
          ],
        }
      : {}),
  });

  const save = async () => {
    if (!dirty || !patch.success) return;
    setError('');
    setBusy(true);
    try {
      await onSubmit(patch.data);
    } catch (failure) {
      setError(
        failure instanceof SettingsTaskPending ? ts('pending') : t('configurationSaveFailed'),
      );
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    if (!busy && (!dirty || (await confirmLeave()))) onClose();
  };

  return (
    <SettingsFormDialog
      title={t('configureNamed', { name: agent.name })}
      busy={busy}
      error={error || (dirty && !patch.success ? t('invalidConfiguration') : '')}
      cancelLabel={actions('cancel')}
      submitLabel={actions('save')}
      submitDisabled={!dirty || !patch.success}
      onClose={() => void close()}
      onSubmit={() => void save()}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 mb-2 text-caption text-muted-foreground">{t('hostPolicy')}</p>
        <label htmlFor={protocolInput}>{t('protocol.label')}</label>
        <Select
          id={protocolInput}
          label={t('protocol.label')}
          value={protocol}
          options={[
            { value: 'auto', label: t('protocol.auto'), hint: t('protocol.autoHint') },
            { value: 'v2', label: t('protocol.v2') },
            { value: 'v1', label: t('protocol.v1') },
          ]}
          onValueChange={setProtocol}
          disabled={busy}
        />
        {observedProtocol && !dirtyProtocol && !dirtyRows ? (
          <span className="text-caption text-muted-foreground">{observedProtocol}</span>
        ) : null}
      </div>
      <fieldset className="m-0 grid min-w-0 gap-2 border-0 p-0">
        <legend className="mb-2 text-body">{t('environment')}</legend>
        {rows.map(({ id, name, kind, value, previous }, index) => (
          <div className="grid min-w-0 gap-2 rounded-lg border border-border p-2" key={id}>
            <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-2">
              <InputGroup>
                <InputField
                  index={0}
                  label={t('environmentVariable', { number: index + 1 })}
                  value={name}
                  readOnly={previous !== undefined}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  onChange={(name) => changeRow(id, { name })}
                />
              </InputGroup>
              <Select
                label={t('environmentMode', { variable: name || index + 1 })}
                value={kind}
                options={[
                  { value: 'set', label: t('environmentSet') },
                  { value: 'unset', label: t('environmentUnset') },
                ]}
                onValueChange={(value) =>
                  changeRow(id, { kind: value === 'unset' ? 'unset' : 'set' })
                }
              />
            </div>
            {kind === 'set' ? (
              <InputGroup>
                <InputField
                  index={0}
                  label={t('environmentValue', { variable: name || index + 1 })}
                  type="password"
                  autoComplete="new-password"
                  placeholder={previous === 'set' ? t('environmentKeep') : undefined}
                  value={value}
                  onChange={(value) => changeRow(id, { value })}
                />
              </InputGroup>
            ) : null}
            <Button
              variant="ghost"
              size="compact"
              className="justify-self-start"
              aria-label={t('environmentRemoveNamed', { variable: name || index + 1 })}
              onClick={() => setRows((all) => all.filter((row) => row.id !== id))}
            >
              {t('environmentRemove')}
            </Button>
          </div>
        ))}
        <Button variant="tertiary" size="compact" className="justify-self-start" onClick={addRow}>
          <Plus aria-hidden />
          {t('environmentAdd')}
        </Button>
      </fieldset>
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={modelsInput}>{t('customModelsInput')}</label>
        <Textarea
          id={modelsInput}
          rows={4}
          value={modelText}
          spellCheck={false}
          className="font-mono"
          onChange={(event) => setModelText(event.target.value)}
        />
      </div>
    </SettingsFormDialog>
  );
}
