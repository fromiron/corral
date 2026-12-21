import type { HarnessApi, McpProbeResult } from '@corral/client';
import type {
  HarnessBindingRef,
  HarnessProfileRevision,
  McpToolRef,
  RegisteredMcpServer,
} from '@corral/contracts';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Select,
} from '@corral/react/components';
import { type RefObject, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../../services.tsx';
import { McpConnection } from '../../harness/McpConnection.tsx';
import type { ToolSettings } from '../../sessionDraft.ts';
import { useImageProfiles } from '../../useImageProfiles.ts';

const DEFAULT = '@default';
const profileKey = (ref: HarnessBindingRef) => `${ref.profileId}@${ref.revision}`;

export function useRequestTools({
  value,
  external,
  sessionId,
  projectId,
  apply,
  disabled,
  returnTo,
}: {
  value: ToolSettings | undefined;
  external: boolean;
  sessionId: string;
  projectId: string;
  apply: (value: ToolSettings | undefined) => void;
  disabled: boolean;
  returnTo: RefObject<HTMLTextAreaElement | null>;
}) {
  const { harnesses } = useServices();
  const t = useTranslations('RequestTools');
  const [dialog, setDialog] = useState<{
    profiles?: HarnessProfileRevision[] | null;
    servers?: RegisteredMcpServer[] | null;
  } | null>(null);
  const open = () => {
    if (disabled) return;
    const pending = {};
    setDialog(pending);
    if (external) {
      const loaded = (servers: RegisteredMcpServer[] | null) =>
        setDialog((current) => (current === pending ? { servers } : current));
      if (harnesses)
        void harnesses.projectTools(projectId).then(
          (config) => loaded(config?.mcpServers ?? []),
          () => loaded(null),
        );
      else loaded(null);
      return;
    }
    const loaded = (profiles: HarnessProfileRevision[] | null) =>
      setDialog((current) => (current === pending ? { profiles } : current));
    if (harnesses) void harnesses.profiles().then(loaded, () => loaded(null));
    else loaded(null);
  };
  const label = [
    value?.editingMode === 'model'
      ? t('model')
      : value?.editingMode === 'hashline'
        ? 'Hashline'
        : null,
    value?.mcpTools?.length ? t('mcpCount', { count: value.mcpTools.length }) : null,
    value?.imageProfile,
    value?.harness ? `${value.harness.profileId} · r${value.harness.revision}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const actions = {
    initial: value,
    onCancel: () => setDialog(null),
    onApply: (next: ToolSettings | undefined) => {
      apply(next);
      setDialog(null);
    },
  };
  return {
    title: t('title'),
    open,
    chip: value ? (
      <Button
        variant="secondary"
        size="compact"
        data-testid="request-tools"
        aria-haspopup="dialog"
        className="mb-1 max-w-full"
        disabled={disabled}
        onClick={open}
      >
        <span className="min-w-0 truncate">{label}</span>
        <span className="shrink-0 text-muted-foreground">{t('once')}</span>
      </Button>
    ) : null,
    dialog: dialog ? (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
      >
        <DialogContent finalFocus={returnTo}>
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
          </DialogHeader>
          {external ? (
            <ExternalTools
              {...actions}
              api={harnesses}
              projectId={projectId}
              sessionId={sessionId}
              servers={dialog.servers}
            />
          ) : (
            <ToolFields {...actions} profiles={dialog.profiles} />
          )}
        </DialogContent>
      </Dialog>
    ) : null,
  };
}

function ToolFields({
  initial,
  profiles,
  onApply,
  onCancel,
}: {
  initial: ToolSettings | undefined;
  profiles: HarnessProfileRevision[] | null | undefined;
  onApply: (value: ToolSettings | undefined) => void;
  onCancel: () => void;
}) {
  const t = useTranslations('RequestTools');
  const images = useImageProfiles();
  const [editing, setEditing] = useState(initial?.editingMode ?? 'pi');
  const [image, setImage] = useState(initial?.imageProfile ?? DEFAULT);
  const [binding, setBinding] = useState(initial?.harness);
  const choices = profiles?.filter((p) => !p.projectMcp && p.profileId !== 'session-default') ?? [];
  const key = binding ? profileKey(binding) : DEFAULT;
  const missingHarness =
    binding && profiles !== undefined && !choices.some((p) => profileKey(p) === key);
  const missingImage =
    image !== DEFAULT &&
    images !== null &&
    !images.some((p) => p.profileId === image && p.available);
  const submit = () => {
    const result: ToolSettings = {
      ...(editing !== 'pi' ? { editingMode: editing } : {}),
      ...(image !== DEFAULT ? { imageProfile: image } : {}),
      ...(binding ? { harness: binding } : {}),
    };
    onApply(Object.keys(result).length ? result : undefined);
  };
  return (
    <>
      <DialogPanel className="grid gap-4">
        <div className="grid gap-1">
          <span className="text-caption">{t('editing')}</span>
          <Select
            label={t('editing')}
            value={editing}
            onValueChange={setEditing}
            options={[
              { value: 'pi', label: t('pi') },
              { value: 'hashline', label: 'Hashline' },
              { value: 'model', label: t('model') },
            ]}
          />
        </div>
        <div className="grid gap-1">
          <span className="text-caption">{t('image')}</span>
          <Select
            label={t('image')}
            value={image}
            onValueChange={setImage}
            options={[
              { value: DEFAULT, label: t('off') },
              ...(image !== DEFAULT && !images?.some((p) => p.profileId === image)
                ? [{ value: image, label: image }]
                : []),
              ...(images ?? []).map((p) => ({
                value: p.profileId,
                label: p.available ? p.label : t('unavailable', { name: p.label }),
              })),
            ]}
          />
          {missingImage ? (
            <span role="alert" className="text-caption text-destructive">
              {t('missingImage')}
            </span>
          ) : images?.length === 0 ? (
            <span className="text-caption text-muted-foreground">{t('addImage')}</span>
          ) : null}
        </div>
        <div className="grid gap-1">
          <span className="text-caption">{t('harness')}</span>
          <Select
            label={t('harness')}
            value={key}
            onValueChange={(value) => {
              const profile = choices.find((p) => profileKey(p) === value);
              setBinding(
                profile ? { profileId: profile.profileId, revision: profile.revision } : undefined,
              );
            }}
            options={[
              { value: DEFAULT, label: t('default') },
              ...(binding && !choices.some((p) => profileKey(p) === key)
                ? [{ value: key, label: key }]
                : []),
              ...choices.map((p) => ({
                value: profileKey(p),
                label: `${p.name} · r${p.revision}`,
              })),
            ]}
          />
          {missingHarness || profiles === null ? (
            <span role="alert" className="text-caption text-destructive">
              {t('missingHarness')}
            </span>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        {initial ? (
          <Button variant="ghost" onClick={() => onApply(undefined)}>
            {t('clear')}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button disabled={Boolean(missingImage || missingHarness)} onClick={submit}>
          {t('apply')}
        </Button>
      </DialogFooter>
    </>
  );
}

function ExternalTools({
  api,
  projectId,
  sessionId,
  servers,
  initial,
  onCancel,
  onApply,
}: {
  api: HarnessApi | null;
  projectId: string;
  sessionId: string;
  servers: RegisteredMcpServer[] | null | undefined;
  initial: ToolSettings | undefined;
  onCancel: () => void;
  onApply: (value: ToolSettings | undefined) => void;
}) {
  const t = useTranslations('RequestTools');
  const [refs, select] = useState<McpToolRef[]>(initial?.mcpTools ?? []);
  const [probes, setProbes] = useState<Record<string, McpProbeResult | null>>({});
  const toggle = (tool: McpToolRef) =>
    select((current) =>
      current.some((r) => r.name === tool.name)
        ? current.filter((r) => r.name !== tool.name)
        : [...current, tool],
    );
  const enabled = servers?.filter((server) => server.enabled !== false);
  const pending = refs.filter(
    (r) => !probes[r.serverId]?.tools.some((tool) => tool.name === r.name),
  );
  return (
    <>
      <DialogPanel className="grid gap-4">
        <p className="text-caption text-muted-foreground">{t('mcpHint')}</p>
        {pending.map((ref) => (
          <Checkbox key={ref.name} label={ref.name} checked onToggle={() => toggle(ref)} />
        ))}
        {!enabled?.length ? (
          <p role="status" className="text-body">
            {t(
              servers === null
                ? 'mcpFailed'
                : servers === undefined
                  ? 'loading'
                  : servers.length
                    ? 'mcpDisabled'
                    : 'mcpEmpty',
            )}
          </p>
        ) : null}
        {api
          ? enabled?.map((server) => (
              <fieldset key={server.id} className="flex min-w-0 flex-col gap-2">
                <legend className="mb-2 text-subtitle">{server.name}</legend>
                <McpConnection
                  api={api}
                  projectId={projectId}
                  server={server}
                  manage={false}
                  contextSession={sessionId}
                  onProbe={(result) =>
                    setProbes((current) => ({ ...current, [server.id]: result }))
                  }
                />
                {probes[server.id]?.tools.length === 0 ? (
                  <p className="text-caption">{t('noTools')}</p>
                ) : null}
                {probes[server.id]?.tools.map((tool) => (
                  <div key={tool.name} className="grid gap-1">
                    <Checkbox
                      label={tool.title || tool.name}
                      checked={refs.some((ref) => ref.name === tool.name)}
                      onToggle={() => toggle({ serverId: server.id, name: tool.name })}
                    />
                    {tool.description ? (
                      <p className="text-caption text-muted-foreground">{tool.description}</p>
                    ) : null}
                  </div>
                ))}
              </fieldset>
            ))
          : null}
      </DialogPanel>
      <DialogFooter>
        {initial ? (
          <Button variant="ghost" onClick={() => onApply(undefined)}>
            {t('clear')}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button
          disabled={refs.length > 64}
          onClick={() => onApply(refs.length ? { mcpTools: refs } : undefined)}
        >
          {t('apply')}
        </Button>
      </DialogFooter>
    </>
  );
}
