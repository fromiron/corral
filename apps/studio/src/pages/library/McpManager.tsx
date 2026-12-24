import type { HarnessApi, McpProbeResult } from '@corral/client';
import type {
  ProjectMcpAddReceipt,
  ProjectToolConfigRevision,
  RegisteredMcpServer,
} from '@corral/contracts';

import {
  Badge,
  Button,
  EmptyState,
  EmptyView,
  fontWeights,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  SectionLabel,
  Switch,
} from '@corral/react/components';
import { Ellipsis, Globe, Terminal } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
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
import { LibraryGroup, LibraryItem, LibrarySplit } from '../../workbench/LibrarySplit.tsx';
import { useMcpAddReceipts } from '../../workbench/mcpAddData.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { settingsRowTarget } from '../../workbench/settingsRowTarget.ts';

export function McpManager({
  api,
  projectId,
  toolbar,
}: {
  api: HarnessApi;
  projectId: string;
  toolbar: HTMLElement | null;
}) {
  const t = useTranslations('Resources'),
    h = useTranslations('Harness');
  const library = useTranslations('Library');
  const more = useTranslations('Library.skills');
  const navigation = useSettingsNavigation();
  const confirmation = useManagementConfirmation();
  const [config, setConfig] = useState<ProjectToolConfigRevision | null>(null),
    [loaded, setLoaded] = useState(false);
  const [history, setHistory] = useState<Awaited<ReturnType<HarnessApi['mcpHistory']>>>([]);
  const [revoke, setRevoke] = useState<(() => void) | null>(null);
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
  const none = loaded && servers.length === 0;
  const wasNone = useRef(none);
  useLayoutEffect(() => {
    if (wasNone.current && !none && document.activeElement === document.body) add.current?.focus();
    wasNone.current = none;
  }, [none]);
  const list = (
    <div className="flex min-w-0 flex-col gap-6">
      {!loaded ? (
        refusal ? null : (
          <p role="status" className="text-body text-muted-foreground">
            {h('busy')}
          </p>
        )
      ) : none ? (
        <EmptyView
          title={t('emptyMcp')}
          action={{ label: t('addMcp'), onClick: () => setEditor({}), ref: add }}
        />
      ) : shownServers.length ? (
        <LibraryGroup title={t('connectedServers')} count={shownServers.length}>
          {shownServers.map((server) => (
            <LibraryItem
              key={server.id}
              id={server.id}
              tile={server.transport === 'http' ? <Globe /> : <Terminal />}
              name={server.name}
              note={server.transport === 'http' ? 'HTTP' : h('mcpStdio')}
              status={
                server.enabled === false ? (
                  <Badge variant="dot" size="compact" color="gray" className="shrink-0">
                    {t('disabled')}
                  </Badge>
                ) : null
              }
              chosen={selection === server.id}
              onClick={() => setSelection(server.id)}
            />
          ))}
        </LibraryGroup>
      ) : (
        <EmptyState title={t('noMatches')} />
      )}
      {history.length ? (
        <section className="flex flex-col gap-3">
          <div>
            <SectionLabel count={history.length}>{t('removedServers')}</SectionLabel>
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
    </div>
  );
  return (
    <div className="grid min-w-0 gap-4">
      {toolbar && !none
        ? createPortal(
            <>
              {servers.length > 5 ? (
                <Input
                  size="compact"
                  className="w-44"
                  aria-label={t('search')}
                  placeholder={t('search')}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              ) : null}
              <Button
                ref={add}
                {...settingsRowTarget(navigation.item, 'mcp-list')}
                size="compact"
                disabled={!loaded}
                onClick={() => setEditor({})}
              >
                {t('addMcp')}
              </Button>
            </>,
            toolbar,
          )
        : null}
      {refusal ? <HarnessRefusal refusal={refusal} /> : null}
      <LibrarySplit
        list={list}
        onClose={() => setSelection('')}
        detail={
          selected && config
            ? {
                id: selected.id,
                label: selected.name,
                actions: (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-compact"
                          aria-label={more('more')}
                          disabled={busy}
                        />
                      }
                    >
                      <Ellipsis />
                    </MenuTrigger>
                    <MenuPopup align="end" className="w-44">
                      <MenuItem onClick={() => setEditor({ server: selected })}>
                        {t('edit')}
                      </MenuItem>
                      {revoke ? (
                        <MenuItem onClick={revoke}>{h('revokeCheckTrust')}</MenuItem>
                      ) : null}
                      <MenuItem
                        onClick={() =>
                          confirmation.request(
                            t('removeMcpConfirm'),
                            () =>
                              void work(() =>
                                api.removeMcp(
                                  projectId,
                                  selected.id,
                                  config.revision,
                                  operationId(),
                                ),
                              ),
                          )
                        }
                      >
                        {t('remove')}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                ),
                children: (
                  <>
                    <p className="-mt-3 text-caption text-muted-foreground">
                      {selected.transport === 'http' ? 'HTTP' : h('mcpStdio')}
                    </p>
                    <Switch
                      className="self-start pl-0"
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
                    {records.state === 'failed' && !latest ? (
                      <div
                        role="alert"
                        className="flex flex-wrap items-center gap-2 text-caption text-danger"
                      >
                        {addText('readFailed')}
                        <Button
                          variant="tertiary"
                          size="compact"
                          onClick={() => refresh((n) => n + 1)}
                        >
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
                        onTrusted={(revoke) => setRevoke(() => revoke)}
                      />
                    ) : null}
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
                        <h3
                          className="text-body"
                          style={{ fontVariationSettings: fontWeights.semibold }}
                        >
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
                                <p className="text-caption text-muted-foreground">
                                  {tool.description}
                                </p>
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="text-caption text-muted-foreground">
                          {t('toolDiscoveryHint')}
                        </p>
                      </section>
                    ) : null}
                    <section aria-label={t('usedBy')} className="flex min-w-0 flex-col gap-2">
                      <h3 className="text-caption text-muted-foreground">{t('usedBy')}</h3>
                      {usages.length ? (
                        <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                          {usages.map((usage) => (
                            <li key={`${usage.binding.profileId}:${usage.binding.revision}`}>
                              <Button
                                variant="tertiary"
                                size="compact"
                                render={
                                  <Link
                                    {...navigation.link(
                                      'harness',
                                      projectId,
                                      `${usage.binding.profileId}:${usage.binding.revision}`,
                                    )}
                                  />
                                }
                              >
                                {usage.name}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <Button
                          variant="tertiary"
                          size="compact"
                          className="self-start"
                          render={<Link {...navigation.link('harness')} />}
                        >
                          {library('openHarnesses')}
                        </Button>
                      )}
                    </section>
                  </>
                ),
              }
            : undefined
        }
      />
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
    </div>
  );
}
