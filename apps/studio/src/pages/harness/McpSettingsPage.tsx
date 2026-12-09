import type { HarnessApi, McpProbeResult } from '@corral/client';
import type {
  ProjectMcpAddReceipt,
  ProjectToolConfigRevision,
  RegisteredMcpServer,
} from '@corral/contracts';

import { Button, cn, EmptyView, fontWeights, Input, Switch } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { CHOSEN_BUTTON_ROW } from '../../workbench/chosenRow.ts';
import { useManagementConfirmation } from '../../workbench/harness/ConfirmAction.tsx';
import {
  HarnessRefusal,
  type HarnessRefusalState,
  useHarnessRefusal,
} from '../../workbench/harness/HarnessRefusal.tsx';
import { McpConnection } from '../../workbench/harness/McpConnection.tsx';
import { McpEditor, mcpDraft } from '../../workbench/harness/McpEditor.tsx';
import { McpSavedAdd } from '../../workbench/harness/McpSavedAdd.tsx';
import { type McpResume, ProjectMcpAdd } from '../../workbench/harness/ProjectMcpAdd.tsx';
import { operationId } from '../../workbench/harness/Target.tsx';
import { useMcpAddReceipts } from '../../workbench/mcpAddData.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { SettingsLayout } from '../settings/SettingsPage.tsx';

export function McpSettingsPage() {
  const { harnesses } = useServices(),
    { projectId } = useSettingsNavigation();
  const t = useTranslations('Harness');
  return (
    <SettingsLayout active="mcp">
      {harnesses && projectId ? (
        <McpManager key={projectId} api={harnesses} projectId={projectId} />
      ) : !harnesses ? (
        <main className="settings-content">
          <p className="text-body text-muted-foreground">{t('localOnly')}</p>
        </main>
      ) : null}
    </SettingsLayout>
  );
}
function McpManager({ api, projectId }: { api: HarnessApi; projectId: string }) {
  const t = useTranslations('Resources'),
    h = useTranslations('Harness');
  const n = useTranslations('Navigation');
  const navigation = useSettingsNavigation();
  const confirmation = useManagementConfirmation();
  const [config, setConfig] = useState<ProjectToolConfigRevision | null>(null),
    [loaded, setLoaded] = useState(false);
  const [history, setHistory] = useState<Awaited<ReturnType<HarnessApi['mcpHistory']>>>([]);
  const [search, setSearch] = useState(''),
    [selection, setSelection] = useState('');
  const [editor, setEditor] = useState<{ server?: RegisteredMcpServer; resume?: McpResume } | null>(
    null,
  );
  const [justAdded, setJustAdded] = useState<ProjectMcpAddReceipt | null>(null);
  const [usages, setUsages] = useState<Awaited<ReturnType<HarnessApi['mcpUsages']>>>([]);
  const [probe, setProbe] = useState<McpProbeResult | null>(null);
  const [pendingEnabled, setPendingEnabled] = useState<{ id: string; value: boolean } | null>(null);
  const [busy, setBusy] = useState(false),
    [refusal, setRefusal] = useState<HarnessRefusalState | null>(null),
    [version, refresh] = useState(0);
  const refused = useHarnessRefusal();
  const active = useRef(true),
    add = useRef<HTMLButtonElement>(null);
  const selected = config?.mcpServers?.find((server) => server.id === selection);
  const records = useMcpAddReceipts(projectId, selection, version);
  const liveReceipt = justAdded?.serverId === selection ? justAdded : null;
  const savedRecords = records.value?.receipts ?? [];
  const additions =
    liveReceipt && !savedRecords.some((r) => r.commandId === liveReceipt.commandId)
      ? [liveReceipt, ...savedRecords]
      : savedRecords;
  const latest = additions[0] ?? null;
  const legacy = records.state === 'ready' && !latest;
  const addText = useTranslations('ProjectMcpAdd');
  const currentReceipt =
    latest &&
    selected?.enabled !== false &&
    (latest.state === 'saved' ||
      (latest.commandId === liveReceipt?.commandId &&
        latest.registration.configRevision === config?.revision))
      ? latest
      : null;
  const added = (receipt: ProjectMcpAddReceipt) => {
    setJustAdded(receipt);
    setSelection(receipt.serverId);
    setEditor(null);
    setProbe(null);
    refresh((v) => v + 1);
    add.current?.focus();
  };

  // Manage in the library opens this page to choose one server (features/library.md): once,
  // after the project's config first loads; the person's own choice wins from then on.
  const carried = useRef(navigation.item);
  useEffect(() => {
    if (!loaded || !carried.current) return;
    const item = carried.current;
    carried.current = undefined;
    if (config?.mcpServers?.some((server) => server.id === item)) setSelection(item);
  }, [loaded, config]);
  const enabledNow = selected
    ? pendingEnabled?.id === selected.id
      ? pendingEnabled.value
      : selected.enabled !== false
    : false;
  const verified = probe?.configRevision === config?.revision ? probe : null;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    let owned = true;
    void version;
    void Promise.all([api.projectTools(projectId), api.mcpHistory(projectId)]).then(
      ([config, history]) => {
        if (owned) {
          setConfig(config);
          setHistory(history);
          setLoaded(true);
        }
      },
      (e) => owned && setRefusal(refused(e)),
    );
    return () => {
      owned = false;
    };
  }, [api, projectId, version, refused]);
  useEffect(() => {
    let owned = true;
    void config?.revision;
    setUsages([]);
    setProbe(null);
    if (selection)
      void api.mcpUsages(projectId, selection).then(
        (value) => owned && setUsages(value),
        (e) => owned && setRefusal(refused(e)),
      );
    return () => {
      owned = false;
    };
  }, [api, projectId, selection, config?.revision, refused]);
  const runSettingsTask = useSettingsTask(`project-tools:${projectId}`);

  async function work(action: () => Promise<ProjectToolConfigRevision>) {
    setBusy(true);
    setRefusal(null);
    try {
      const saved = await runSettingsTask(action);
      if (active.current) {
        setConfig(saved);
        setProbe(null);
        refresh((n) => n + 1);
      }
    } catch (e) {
      if (active.current) setRefusal(refused(e));
    } finally {
      if (active.current) {
        setBusy(false);
        setPendingEnabled(null);
      }
    }
  }
  const servers = config?.mcpServers ?? [];
  const shownServers = servers.filter((server) =>
    server.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  // No server registered: one empty state that carries the Add action.
  const none = loaded && servers.length === 0;
  // The first saved server replaces the empty state and the Add focus went back to; focus moves
  // on to the Add above the list.
  const wasNone = useRef(none);
  useLayoutEffect(() => {
    if (wasNone.current && !none && document.activeElement === document.body) add.current?.focus();
    wasNone.current = none;
  }, [none]);
  return (
    <main className="settings-content">
      <section
        {...settingsRowTarget(navigation.item, 'mcp-list')}
        aria-label={t('mcp')}
        className="flex flex-wrap items-center gap-3"
      >
        {none ? null : (
          <Input
            className="min-w-0 flex-1 sm:max-w-72"
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        )}
        {none ? (
          <EmptyView
            className="w-full"
            title={t('emptyMcp')}
            action={{ label: t('add'), onClick: () => setEditor({}), ref: add }}
          />
        ) : (
          <Button ref={add} className="ml-auto" disabled={!loaded} onClick={() => setEditor({})}>
            <Plus size={16} />
            {t('add')}
          </Button>
        )}
      </section>
      {refusal ? <HarnessRefusal refusal={refusal} /> : null}
      <div className="flex flex-col gap-6 empty:hidden">
        {none ? null : (
          <section className="settings-list max-h-80 overflow-y-auto" aria-label={t('mcp')}>
            {!loaded ? (
              <p role="status" className="p-5 text-body text-muted-foreground">
                {h('busy')}
              </p>
            ) : !shownServers.length ? (
              <p className="p-5 text-body text-muted-foreground">{t('noMatches')}</p>
            ) : (
              <ul className="flex flex-col">
                {shownServers.map((server) => (
                  <li key={server.id}>
                    <Button
                      variant="ghost"
                      aria-pressed={selection === server.id}
                      onClick={() => {
                        setSelection(server.id);
                      }}
                      className={cn(
                        'h-auto w-full flex-col items-start gap-1.5 whitespace-normal p-3 text-left',
                        selection === server.id && CHOSEN_BUTTON_ROW,
                      )}
                    >
                      <span style={{ fontVariationSettings: fontWeights.semibold }}>
                        {server.name}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {server.transport === 'http' ? 'HTTP' : h('mcpStdio')} ·{' '}
                        {t(server.enabled === false ? 'disabled' : 'enabled')}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {selected && config ? (
          <section className="flex flex-col gap-6" aria-label={t('details')}>
            <section className="settings-row">
              <div>
                <h3>{selected.name}</h3>
                <p>
                  {selected.transport === 'http' ? 'HTTP' : h('mcpStdio')}
                  {usages.length
                    ? ` · ${usages.map((usage) => `${usage.name} · r${usage.binding.revision}`).join(', ')}`
                    : ` · ${t('mcpUsageEmpty')}`}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="tertiary"
                  disabled={busy}
                  onClick={() => setEditor({ server: selected })}
                >
                  {t('edit')}
                </Button>
                {legacy ? (
                  <Button variant="tertiary" render={<Link {...navigation.link('harness')} />}>
                    {n('connectWorkStyle')}
                  </Button>
                ) : null}
              </div>
            </section>
            {records.state === 'failed' && !latest ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-caption text-danger"
              >
                {addText('readFailed')}
                <Button variant="tertiary" size="compact" onClick={() => refresh((n) => n + 1)}>
                  {addText('tryAgain')}
                </Button>
              </div>
            ) : null}
            {latest ? (
              <McpSavedAdd
                key={selected.id + ':' + latest.commandId}
                projectId={projectId}
                api={api}
                server={selected}
                receipts={additions}
                current={currentReceipt}
                busy={busy}
                onSaved={added}
                onEdit={() => setEditor({ server: selected })}
                onRoles={(receipt) => setEditor({ resume: { server: selected, receipt } })}
                onProbe={setProbe}
              />
            ) : null}
            <div className="settings-row flex-col items-start gap-1">
              <Switch
                label={t('enabled')}
                checked={enabledNow}
                disabled={busy}
                onToggle={() => {
                  const enabled = !enabledNow;
                  setPendingEnabled({ id: selected.id, value: enabled });
                  void work(() =>
                    api.saveMcp(
                      projectId,
                      config.revision,
                      operationId(),
                      { ...mcpDraft(selected), enabled },
                      selected.id,
                    ),
                  );
                }}
              />
              {legacy ? <p className="text-caption">{t('mcpEnableHint')}</p> : null}
            </div>
            {legacy ? (
              <McpConnection
                key={`${config.revision}:${selected.id}`}
                api={api}
                projectId={projectId}
                server={selected}
                onProbe={setProbe}
                disabled={busy}
              />
            ) : null}
            {verified ? (
              <section className="settings-surface flex flex-col gap-3">
                <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
                  {t('probeObserved', {
                    time: new Date(verified.observedAt).toLocaleTimeString(),
                    count: verified.tools.length,
                  })}
                </h3>
                {!verified.tools.length ? (
                  <p className="text-body text-muted-foreground">{t('probeEmpty')}</p>
                ) : (
                  <ul className="flex flex-col gap-2 text-body">
                    {verified.tools.map((tool) => (
                      <li key={tool.name}>
                        {tool.title}
                        <p className="text-caption text-muted-foreground">{tool.description}</p>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-caption text-muted-foreground">{t('toolDiscoveryHint')}</p>
              </section>
            ) : null}
            <section className="settings-row">
              <div>
                <h3>{t('remove')}</h3>
              </div>
              <Button
                variant="tertiary"
                disabled={busy}
                onClick={() => {
                  confirmation.request(
                    t('removeMcpConfirm'),
                    () =>
                      void work(() =>
                        api.removeMcp(projectId, selected.id, config.revision, operationId()),
                      ),
                  );
                }}
              >
                {t('remove')}
              </Button>
            </section>
          </section>
        ) : null}
      </div>
      {history.length ? (
        <section className="flex flex-col gap-3">
          <div>
            <h3 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
              {t('removedServers')}
            </h3>
            <p className="mt-1 text-caption text-muted-foreground">{t('mcpRestored')}</p>
          </div>
          <ul className="flex flex-col gap-3">
            {history.map((item) => (
              <li
                key={`${item.server.id}:${item.configRevision}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <span className="text-body">
                  {item.server.name} · r{item.configRevision}
                </span>
                <div className="flex gap-2">
                  {item.canRestore ? (
                    <Button
                      variant="tertiary"
                      disabled={busy}
                      onClick={() =>
                        void work(() =>
                          api.removeMcp(
                            projectId,
                            item.server.id,
                            config?.revision ?? 0,
                            operationId(),
                            item.configRevision,
                          ),
                        )
                      }
                    >
                      {t('restore')}
                    </Button>
                  ) : null}
                  {item.server.transport === 'http' &&
                  item.server.auth.kind !== 'none' &&
                  item.fingerprint ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        confirmation.request(
                          t('logoutHint'),
                          () =>
                            void api
                              .signOutMcp(
                                projectId,
                                item.server.id,
                                item.fingerprint!,
                                item.configRevision,
                              )
                              .catch((e) => setRefusal(refused(e))),
                        );
                      }}
                    >
                      {t('forgetAuth')}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {editor && !editor.server ? (
        <ProjectMcpAdd
          projectId={projectId}
          {...(editor.resume ? { resume: editor.resume } : {})}
          onClose={() => {
            setEditor(null);
            add.current?.focus();
          }}
          onSaved={added}
        />
      ) : editor?.server ? (
        <McpEditor
          api={api}
          projectId={projectId}
          revision={config?.revision ?? 0}
          server={editor.server}
          onClose={() => {
            setEditor(null);
            add.current?.focus();
          }}
          onSaved={(saved) => {
            setConfig(saved);
            setSelection(editor.server?.id ?? saved.mcpServers?.at(-1)?.id ?? '');
            setJustAdded(null);
            setEditor(null);
            setProbe(null);
            refresh((n) => n + 1);
            add.current?.focus();
          }}
        />
      ) : null}
      {confirmation.dialog}
    </main>
  );
}
