import {
  ApiError,
  type CatalogProvider,
  type DecisionProvider,
  type EndpointConfig,
  type LoginView,
  type ModelConfig,
  type ModelProfileView,
  type ProviderAuthView,
} from '@corral/client';
import { readableModelName } from '@corral/core';
import {
  Button,
  ConnectedMark,
  ConnectionDirectory,
  type ConnectionDirectoryEntry,
  ConnectionDiscovery,
  ConnectionSheet,
  InputCopy,
  InputField,
  InputGroup,
  providerMark,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
} from '@corral/react/components';
import { ArrowLeft, Download, ExternalLink, Globe, Terminal } from '@corral/react/icons';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { installedAgent } from '../../workbench/externalModelOptions.ts';
import { useModelSettingsRefresh } from '../../workbench/modelSettings.tsx';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { AgentRegistryFace } from './AgentRegistryFace.tsx';
import { ApiKeyInput, DecisionAccountInput } from './ApiKeyInput.tsx';
import {
  type AgentConnections,
  AgentFoundFace,
  type AgentPreset,
  AgentRegisterFace,
  agentMark,
  allObserved,
} from './ExternalAgentsSettings.tsx';
import { ModelImportPanel } from './ModelImportPanel.tsx';
import { endpointIdFor, modelReady, offeredToAdd } from './modelConnections.ts';

/** Where the dialog opens: the directory, one provider's connect face, an address, an import or the ACP Registry. */
export type AddConnectionStart =
  | { face: 'find' }
  | { face: 'import' }
  | { face: 'connect'; providerId: string; method?: 'oauth' | 'apiKey' }
  | { face: 'address'; providerId?: string }
  | { face: 'registry'; query?: string };

type Face =
  | { face: 'find' }
  | { face: 'import' }
  | { face: 'connect'; providerId: string; method: Method | null }
  | { face: 'address'; providerId: string | null; editing: boolean }
  | { face: 'found'; providerId: string }
  | { face: 'decisionSaved'; providerId: string }
  | { face: 'agent'; preset: AgentPreset }
  | { face: 'registry'; query?: string }
  | { face: 'agentFound'; agentId: string };

type Method = 'oauth' | 'apiKey';

const ADDRESS = '__address';
const REGISTRY = '__acp_registry';
/** How often a face reads the lists again while it waits for them to settle. */
const READ_EVERY = 1500;
/** Reads after a sign-in left the list with no connection showing before it counts as ended. */
const SETTLE_READS = 3;
/** Reads of a found face's model list before it stops asking and says the read failed. */
const LIST_READS = 20;

/** A sign-in the dialog follows: started by a face, or picked up from the lists. */
interface Followed {
  providerId: string;
  /** The server has it: a read showed it, or starting it was answered. */
  seen: boolean;
  /** Picked up from the lists rather than started here. */
  adopted: boolean;
}

type Draft = {
  name?: string;
  address?: string;
  access?: EndpointConfig['access'];
  key?: string;
  accountId?: string;
  decisionsOnly?: boolean;
};

const POPULAR = [
  'anthropic',
  'openai',
  'openai-codex',
  'google',
  'deepseek',
  'openrouter',
  'github-copilot',
  'xai',
];
const rankOf = (providerId: string) => {
  const at = POPULAR.indexOf(providerId);
  return at < 0 ? POPULAR.length : at;
};

const providerAliases: Record<string, string> = {
  typesafe: '타입세이프 타입 세이프',
  openai: '오픈AI 오픈에이아이',
  google: '구글 제미나이',
  openrouter: '오픈라우터',
  baseten: '베이스텐',
  'cloudflare-workers-ai': '클라우드플레어',
  'github-copilot': '깃허브 코파일럿',
  opencode: '오픈코드 젠',
  'opencode-go': '오픈코드 고',
  radius: '레이디우스',
  'vercel-ai-gateway': '버셀',
};
const providerKeywords = (id: string) => [id, providerAliases[id]].filter(Boolean).join(' ');

const conflicted = (failure: unknown) =>
  failure instanceof ApiError && failure.code === 'REVISION_CONFLICT';

/** https anywhere; http only on this computer, where a key cannot leave it (the server agrees). */
function addressUrl(text: string): URL | null {
  try {
    const url = new URL(text.trim());
    if (url.protocol === 'https:') return url;
    return url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
      ? url
      : null;
  } catch {
    return null;
  }
}

/**
 * Add provider: one dialog whose faces are find → connect → found
 * (features/model-connections.md, 연결). A typed key, token or callback address is never shown
 * again once sent; leaving with typed input asks first.
 */
export function AddConnectionDialog({
  open,
  onOpenChange,
  start,
  providers,
  catalog,
  config,
  profiles,
  agents,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  start: AddConnectionStart;
  providers: ProviderAuthView[];
  catalog: CatalogProvider[];
  config: ModelConfig | null;
  profiles: ModelProfileView[];
  agents?: AgentConnections | null;
}) {
  const { finishFirstModel, candidate, close: closeSettings } = useSettingsNavigation();
  const [firstConnection] = useState(() => !profiles.some(modelReady));
  const t = useTranslations('AddConnection');
  const te = useTranslations('ExternalAgents');
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  const methodsOf = (providerId: string) =>
    catalog.find((entry) => entry.providerId === providerId)?.methods ??
    providers.find((entry) => entry.providerId === providerId)?.methods ?? {
      oauth: false,
      apiKey: false,
    };
  const methodFor = (providerId: string): Method | null => {
    const { oauth, apiKey } = methodsOf(providerId);
    if (oauth && apiKey)
      return providers.find((entry) => entry.providerId === providerId)?.login ? 'oauth' : null;
    return oauth ? 'oauth' : 'apiKey';
  };
  const initial = (from: AddConnectionStart): Face =>
    from.face === 'connect'
      ? {
          face: 'connect',
          providerId: from.providerId,
          method: from.method ?? methodFor(from.providerId),
        }
      : from.face === 'address'
        ? {
            face: 'address',
            providerId: from.providerId ?? null,
            editing: Boolean(from.providerId),
          }
        : from;
  const [face, setFace] = useState<Face>(() => initial(start));
  const [directory, setDirectory] = useState(start.face === 'registry' ? 'acp' : 'models');
  const [query, setQuery] = useState('');
  const [agentQuery, setAgentQuery] = useState('');
  const [typed, setTyped] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const keep = (id: string) => (change: Draft) =>
    setDrafts((all) => ({ ...all, [id]: { ...all[id], ...change } }));
  const endpoint =
    face.face === 'address' && face.providerId
      ? config?.modelProviders.find((entry) => entry.id === face.providerId)
      : undefined;
  const shown =
    face.face === 'address'
      ? `address:${endpoint?.id ?? ''}`
      : face.face === 'connect' && face.method === 'apiKey'
        ? `key:${face.providerId}`
        : null;
  const kept = Object.entries(drafts).some(
    ([id, draft]) => id !== shown && (draft.key || draft.accountId || draft.name || draft.address),
  );
  const confirmLeave = useSettingsForm({ dirty: typed || kept });

  // A sign-in this dialog follows and has not seen finish; leaving cancels it.
  const login = useRef<Followed | null>(null);
  const cancelLogin = () => {
    const running = login.current;
    login.current = null;
    if (running) stopLogin(running.providerId);
  };
  const stopLogin = (providerId: string) =>
    void models
      ?.cancelLogin(providerId)
      .then(() => refresh())
      .catch(() => {});
  const addressVisit = useRef<{ unconnected: string | null; pending: Promise<void> | null }>({
    unconnected: null,
    pending: null,
  });
  const discardUnconnected = useCallback(() => {
    const visit = addressVisit.current;
    if (!models || (!visit.unconnected && !visit.pending)) return;
    addressVisit.current = { unconnected: null, pending: null };
    void (async () => {
      await visit.pending?.catch(() => {});
      const id = visit.unconnected;
      if (!id) return;
      const now = await models.config();
      if (now.modelProviders.some((entry) => entry.id === id))
        await models.saveConfig({
          revision: now.revision,
          modelProfiles: now.modelProfiles,
          modelProviders: now.modelProviders.filter((entry) => entry.id !== id),
        });
      await models.logout(id).catch(() => {});
      await refresh();
    })().catch(() => {});
  }, [models, refresh]);
  useEffect(
    () => () => {
      const running = login.current;
      if (running) void models?.cancelLogin(running.providerId).catch(() => {});
      discardUnconnected();
    },
    [models, discardUnconnected],
  );
  const go = (next: Face) => {
    if (face.face === 'connect' && (next.face !== 'found' || next.providerId !== face.providerId))
      cancelLogin();
    if (face.face === 'address' && next.face !== 'found') discardUnconnected();
    setTyped(false);
    setFace(next);
  };
  const close = async () => {
    if ((typed || kept) && !(await confirmLeave())) return;
    if (face.face !== 'found') cancelLogin();
    discardUnconnected();
    setDrafts({});
    onOpenChange(false);
  };

  const nameOf = (providerId: string) =>
    catalog.find((entry) => entry.providerId === providerId)?.name ??
    providers.find((entry) => entry.providerId === providerId)?.name ??
    providerId;
  const title =
    face.face === 'find'
      ? t('title.find')
      : face.face === 'import'
        ? t('title.import')
        : face.face === 'address'
          ? face.editing && endpoint
            ? endpoint.name
            : t('title.address')
          : face.face === 'agent'
            ? (agents?.presets.find((item) => item.preset === face.preset)?.name ?? te('custom'))
            : face.face === 'agentFound'
              ? (agents?.agents.find((item) => item.agentId === face.agentId)?.name ?? te('custom'))
              : face.face === 'registry'
                ? te('registryName')
                : nameOf(face.providerId);

  const back = (
    <Button variant="tertiary" onClick={() => go({ face: 'find' })}>
      <ArrowLeft aria-hidden />
      {t('back')}
    </Button>
  );

  let body: ReactNode = null;
  if (face.face === 'find') {
    const connected = new Set(providers.filter((p) => p.signedIn).map((p) => p.providerId));
    const modelEntries: ConnectionDirectoryEntry[] = [
      {
        id: ADDRESS,
        name: t('address'),
        logo: Globe,
        description: t('addressHint'),
        keywords: 'openai compatible endpoint url ollama lm studio vllm',
      },
      ...catalog
        .filter(
          (entry) =>
            !entry.endpoint &&
            (entry.methods.oauth || entry.methods.apiKey) &&
            offeredToAdd(entry.providerId, providers, config),
        )
        .sort(
          (a, b) =>
            rankOf(a.providerId) - rankOf(b.providerId) ||
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
        )
        .map((entry) => {
          const logo = providerMark(entry.providerId);
          return {
            id: entry.providerId,
            name: entry.name,
            ...(logo ? { logo } : {}),
            description: [
              entry.methods.oauth ? t('methods.oauth') : null,
              entry.methods.apiKey ? t('methods.apiKey') : null,
            ]
              .filter(Boolean)
              .join(' · '),
            keywords: providerKeywords(entry.providerId),
            ...(connected.has(entry.providerId)
              ? { trailing: <ConnectedMark label={t('connected')} /> }
              : {}),
          };
        }),
    ];
    const modelDirectory = (
      <ConnectionDirectory
        entries={modelEntries}
        query={query}
        onQueryChange={setQuery}
        onPick={(entry) =>
          go(
            entry.id === ADDRESS
              ? { face: 'address', providerId: null, editing: false }
              : { face: 'connect', providerId: entry.id, method: methodFor(entry.id) },
          )
        }
        labels={{
          search: t('search'),
          directory: t('providers'),
          noMatch: (q) => t('noMatch', { query: q }),
        }}
        footer={
          <Button
            variant="ghost"
            size="compact"
            className="justify-self-start text-muted-foreground"
            onClick={() => go({ face: 'import' })}
          >
            <Download aria-hidden />
            {t('importEntry')}
          </Button>
        }
      />
    );
    body = modelDirectory;
    if (agents) {
      const agentEntries: ConnectionDirectoryEntry[] = [
        ...(agents.registry
          ? [
              {
                id: REGISTRY,
                name: te('registryName'),
                logo: Download,
                description: te('registryHint'),
              },
            ]
          : []),
        ...agents.presets.map((item) => {
          const installed = installedAgent(item, agents.agents);
          const logo = agentMark(item);
          return {
            id: item.preset,
            name: item.name,
            ...(logo ? { logo } : {}),
            description: [
              te('presetHint', { command: item.command.join(' ') }),
              installed && te('openAgent', { name: installed.name }),
            ]
              .filter(Boolean)
              .join(' · '),
            keywords: `acp agent ${item.command.join(' ')}`,
            ...(agents.agents.some((agent) => agent.preset === item.preset && allObserved(agent))
              ? { trailing: <ConnectedMark label={t('connected')} /> }
              : {}),
          };
        }),
        {
          id: 'custom',
          name: te('custom'),
          logo: Terminal,
          description: te('directory'),
          keywords: 'acp agent command',
        },
      ];
      body = (
        <Tabs value={directory} onValueChange={setDirectory} className="grid gap-3">
          <TabsList aria-label={t('how')} className="w-full">
            <TabItem value="models" label={t('modelProviders')} className="flex-1" />
            <TabItem value="acp" label={t('agents.title')} className="flex-1" />
          </TabsList>
          <TabPanel value="models" keepMounted tabIndex={-1}>
            {modelDirectory}
          </TabPanel>
          <TabPanel value="acp" keepMounted tabIndex={-1}>
            <p className="mt-0 mb-3 text-caption text-muted-foreground">{t('agents.auth')}</p>
            <ConnectionDirectory
              entries={agentEntries}
              query={agentQuery}
              onQueryChange={setAgentQuery}
              onPick={(entry) =>
                go(
                  entry.id === REGISTRY
                    ? { face: 'registry' }
                    : { face: 'agent', preset: entry.id as AgentPreset },
                )
              }
              labels={{
                search: t('agents.search'),
                directory: t('agents.title'),
                noMatch: (q) => t('agents.noMatch', { query: q }),
              }}
            />
          </TabPanel>
        </Tabs>
      );
    }
  } else if (face.face === 'import') {
    body = (
      <div className="grid gap-4">
        <ModelImportPanel onTyped={setTyped} />
        <div className="flex justify-start">{back}</div>
      </div>
    );
  } else if (face.face === 'connect') {
    const methods = methodsOf(face.providerId);
    const both = methods.oauth && methods.apiKey;
    body = (
      <div className="grid gap-4">
        {face.method === null ? (
          <>
            <fieldset aria-label={t('how')} className="m-0 grid grid-cols-2 gap-2 border-0 p-0">
              <Button variant="tertiary" onClick={() => setFace({ ...face, method: 'oauth' })}>
                {t('methods.oauth')}
              </Button>
              <Button variant="tertiary" onClick={() => setFace({ ...face, method: 'apiKey' })}>
                {t('methods.apiKey')}
              </Button>
            </fieldset>
            <div className="flex justify-start">{back}</div>
          </>
        ) : null}
        {face.method !== null && both ? (
          <Tabs
            value={face.method}
            onValueChange={(method) => {
              if (method === face.method) return;
              cancelLogin();
              setTyped(false);
              setFace({ ...face, method: method as Method });
            }}
            className="w-full"
          >
            <TabsList aria-label={t('how')} className="w-full">
              <TabItem value="oauth" label={t('methods.oauth')} className="flex-1" />
              <TabItem value="apiKey" label={t('methods.apiKey')} className="flex-1" />
            </TabsList>
          </Tabs>
        ) : null}
        {face.method === null ? null : face.method === 'oauth' ? (
          <SignInFace
            key={face.providerId}
            providerId={face.providerId}
            provider={providers.find((p) => p.providerId === face.providerId)}
            login={login}
            onTyped={setTyped}
            onDone={() => go({ face: 'found', providerId: face.providerId })}
            back={back}
          />
        ) : (
          <KeyFace
            key={face.providerId}
            providerId={face.providerId}
            draft={drafts[`key:${face.providerId}`] ?? {}}
            onDraft={keep(`key:${face.providerId}`)}
            supportsDecisions={
              !!config?.decisionProviders?.some((item) => item.provider === face.providerId)
            }
            replacesLogin={providers.some(
              (item) => item.providerId === face.providerId && item.method === 'oauth',
            )}
            revision={config?.revision}
            onTyped={setTyped}
            onDone={(decisionsOnly) =>
              go({ face: decisionsOnly ? 'decisionSaved' : 'found', providerId: face.providerId })
            }
            back={back}
          />
        )}
      </div>
    );
  } else if (face.face === 'decisionSaved') {
    body = (
      <div className="grid gap-4">
        <p role="status" className="m-0 text-body">
          {t('decisionSaved', { name: nameOf(face.providerId) })}
        </p>
        <Button className="justify-self-end" variant="primary" onClick={() => void close()}>
          {t('done')}
        </Button>
      </div>
    );
  } else if (face.face === 'address') {
    const visit = addressVisit.current;
    body = (
      <AddressFace
        endpoint={endpoint ?? null}
        draft={drafts[`address:${endpoint?.id ?? ''}`] ?? {}}
        onDraft={(change) => {
          if (addressVisit.current === visit) keep(`address:${endpoint?.id ?? ''}`)(change);
        }}
        editing={face.editing}
        config={config}
        providers={providers}
        takenIds={[
          ...catalog.map((entry) => entry.providerId),
          ...providers.map((entry) => entry.providerId),
        ]}
        onTyped={setTyped}
        onPending={(work) => {
          visit.pending = work;
        }}
        onSavedNew={(id) => {
          visit.unconnected = id;
        }}
        onDone={(id) => {
          visit.unconnected = null;
          if (addressVisit.current !== visit) return;
          setDrafts(({ [`address:${endpoint?.id ?? ''}`]: _done, ...rest }) => rest);
          go({ face: 'found', providerId: id });
        }}
        back={face.editing ? null : back}
      />
    );
  } else if (face.face === 'agent') {
    const existing = installedAgent({ preset: face.preset }, agents?.agents ?? []);
    body = agents ? (
      <AgentRegisterFace
        key={face.preset}
        preset={face.preset}
        presets={agents.presets}
        alternative={
          existing && {
            name: existing.name,
            open: () => go({ face: 'agentFound', agentId: existing.agentId }),
          }
        }
        onTyped={setTyped}
        onRegister={async (input) => {
          const agent = await agents.register(input);
          go({ face: 'agentFound', agentId: agent.agentId });
        }}
        back={back}
      />
    ) : null;
  } else if (face.face === 'registry') {
    const registry = agents?.registry;
    body = registry ? (
      <AgentRegistryFace
        initialQuery={face.query}
        agents={agents?.agents ?? []}
        openAgent={(agentId) => go({ face: 'agentFound', agentId })}
        list={registry.list}
        onInstall={async (input) => {
          const agent = await registry.install(input);
          go({ face: 'agentFound', agentId: agent.agentId });
        }}
        back={back}
      />
    ) : null;
  } else if (face.face === 'agentFound') {
    const agent = agents?.agents.find((item) => item.agentId === face.agentId);
    const existing =
      agent?.observed.binary === 'missing'
        ? installedAgent(agent, agents?.agents ?? [])
        : undefined;
    body = agents ? (
      <AgentFoundFace
        agent={agent}
        alternative={
          existing && {
            name: existing.name,
            open: () => go({ face: 'agentFound', agentId: existing.agentId }),
          }
        }
        work={agents.busy.get(face.agentId)}
        error={agents.errors[face.agentId] ?? null}
        onCheck={() => agents.check(face.agentId)}
        onDiscover={() => agents.discover(face.agentId)}
        onInstallFromRegistry={
          agents.registry
            ? (query) => go({ face: 'registry', ...(query ? { query } : {}) })
            : undefined
        }
        onDone={() => onOpenChange(false)}
        doneLabel={t('done')}
      />
    ) : null;
  } else {
    body = (
      <FoundFace
        providerId={face.providerId}
        profiles={profiles}
        onDone={(usable) => {
          onOpenChange(false);
          if (firstConnection && usable) {
            if (candidate === 'first-request') closeSettings?.();
            else void finishFirstModel?.();
          }
        }}
      />
    );
  }

  return (
    <ConnectionSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) void close();
      }}
      face={
        face.face === 'connect' || face.face === 'found'
          ? `${face.face}:${face.providerId}`
          : face.face === 'agent'
            ? `agent:${face.preset}`
            : face.face === 'agentFound'
              ? `agentFound:${face.agentId}`
              : face.face
      }
      title={title}
      closeLabel={t('close')}
      focusTitle={face.face !== 'find'}
      data-settings-sheet
    >
      {body}
    </ConnectionSheet>
  );
}

/**
 * The models a connection gave, read again until its list is there: a partial read says the list
 * is still being read rather than that there are none.
 */
function FoundFace({
  providerId,
  profiles,
  onDone,
}: {
  providerId: string;
  profiles: ModelProfileView[];
  onDone: (usable: boolean) => void;
}) {
  const t = useTranslations('AddConnection');
  const refresh = useModelSettingsRefresh();
  const found = profiles
    .filter((view) => view.provider === providerId && modelReady(view))
    .map((view) => ({ id: view.modelId, name: readableModelName(view) }));
  const unique = [...new Map(found.map((item) => [item.id, item])).values()];
  const reading = unique.length === 0;
  const [reads, setReads] = useState(0);
  const [cause, setCause] = useState<string | null>(null);
  const stopped = reading && reads >= LIST_READS;
  useEffect(() => {
    if (!reading || reads >= LIST_READS) return;
    const timer = setTimeout(() => {
      void refresh()
        .then(
          () => setCause(null),
          (failure: unknown) =>
            setCause(failure instanceof Error ? failure.message : String(failure)),
        )
        .finally(() => setReads((n) => n + 1));
    }, READ_EVERY);
    return () => clearTimeout(timer);
  }, [reading, reads, refresh]);
  return (
    <div className="grid gap-4">
      {stopped ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {cause ? t('listFailedBecause', { message: cause }) : t('listFailed')}
        </p>
      ) : (
        <ConnectionDiscovery
          working={reading}
          items={unique}
          labels={{
            reading: t('reading'),
            before: t('foundBefore'),
            after: (count) => t('foundAfter', { count }),
            list: t('foundList'),
            more: (count) => t('more', { count }),
          }}
        />
      )}
      <div className="flex items-center justify-end gap-2">
        {stopped ? (
          <Button variant="tertiary" onClick={() => setReads(0)}>
            {t('tryAgain')}
          </Button>
        ) : null}
        <Button variant="primary" onClick={() => onDone(unique.length > 0)}>
          {t('done')}
        </Button>
      </div>
    </div>
  );
}

/**
 * The failure line of a face: the server's own reason as it gave it (such as a provider that
 * needs more than a key), or "Not saved" with what went wrong before the server answered.
 */
function failureText(
  failure: unknown,
  t: ReturnType<typeof useTranslations<'AddConnection'>>,
  ts: ReturnType<typeof useTranslations<'SettingsDialog'>>,
) {
  // The same write still running from before: said in the settings' own words.
  if (failure instanceof SettingsTaskPending) return ts('pending');
  if (failure instanceof ApiError)
    return failure.code === 'REVISION_CONFLICT' ? t('conflict') : failure.message;
  return t('notSaved', {
    message: failure instanceof Error ? failure.message : String(failure),
  });
}

function SignInFace({
  providerId,
  provider,
  login,
  onTyped,
  onDone,
  back,
}: {
  providerId: string;
  provider: ProviderAuthView | undefined;
  login: { current: Followed | null };
  onTyped: (typed: boolean) => void;
  onDone: () => void;
  back: ReactNode;
}) {
  const t = useTranslations('AddConnection');
  const ts = useTranslations('SettingsDialog');
  const tc = useTranslations('Connections');
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  // Each face's own task: a start left behind by an earlier face never blocks this one's.
  const runTask = useSettingsTask(`sign-in:${providerId}:${useId()}`);
  const [started, setStarted] = useState<LoginView | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The sign-in left the lists without a connection: it ended unfinished.
  const [ended, setEnded] = useState(false);
  // Reads since the sign-in left the lists with no connection showing yet.
  const [missed, setMissed] = useState(0);
  const [pasting, setPasting] = useState(false);
  const [redirect, setRedirect] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => onTyped(Boolean(redirect)), [redirect, onTyped]);

  // Connected by a sign-in of Corral's own: a key, or a login borrowed from another tool, that
  // the provider already had does not count as this sign-in finishing.
  const finished = (p: ProviderAuthView | undefined) =>
    Boolean(p?.signedIn && p.method === 'oauth' && p.source !== 'codex-cli');

  const pending = useRef(false);
  const start = async () => {
    if (!models || pending.current) return;
    pending.current = true;
    setStarting(true);
    setError(null);
    setEnded(false);
    setMissed(0);
    setStarted(null);
    const mine: Followed = { providerId, seen: false, adopted: false };
    login.current = mine;
    let view: LoginView;
    try {
      view = await runTask(() => models.startLogin(providerId));
    } catch (failure) {
      // Only this face's own sign-in stops being followed; a later face's is left alone.
      if (login.current === mine) {
        login.current = null;
        setError(failureText(failure, t, ts));
      }
      return;
    } finally {
      pending.current = false;
      setStarting(false);
    }
    if (login.current !== mine) {
      // Left while it started: cancel it unless another face now follows this provider.
      if (login.current?.providerId !== providerId)
        void models.cancelLogin(providerId).catch(() => {});
      return;
    }
    // The server has it now, whether or not the next read shows it.
    mine.seen = true;
    setStarted(view);
    void refresh().catch(() => {});
  };
  // Choosing subscription sign-in starts it: the provider page is the next step.
  const once = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The sign-in starts once per face.
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    if (provider?.login && provider.login.state !== 'failed') {
      login.current = { providerId, seen: true, adopted: true };
      return;
    }
    void start();
  }, []);

  const view = provider?.login ?? started;
  const listed = Boolean(provider?.login);
  // The lists show the sign-in, then it is gone with the provider connected by it: it finished.
  useEffect(() => {
    const running = login.current;
    if (running?.providerId !== providerId) return;
    if (provider?.login) {
      running.seen = true;
      // Reads without it count again from when it next leaves the lists.
      if (missed) setMissed(0);
      return;
    }
    if (running.seen && finished(provider)) {
      login.current = null;
      onDone();
    }
  });
  // Gone from the lists with no connection showing yet: read again until it settles, then start
  // a picked-up sign-in again, or say this one ended.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reads follow the sign-in's own state.
  useEffect(() => {
    const running = login.current;
    if (running?.providerId !== providerId || !running.seen || listed || ended) return;
    if (finished(provider)) return;
    if (missed >= SETTLE_READS) {
      if (running.adopted) void start();
      else {
        login.current = null;
        setEnded(true);
      }
      return;
    }
    const timer = setTimeout(() => {
      void refresh()
        .catch(() => {})
        .finally(() => setMissed((n) => n + 1));
    }, READ_EVERY);
    return () => clearTimeout(timer);
  }, [started, listed, missed, ended, provider?.signedIn, provider?.method]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const url = redirect.trim();
    if (!url || !models) return;
    setBusy(true);
    setError(null);
    try {
      const accepted = await runTask(() => models.submitRedirect(providerId, url));
      // Sent: the address is not shown again, accepted or not.
      setRedirect('');
      if (!accepted) {
        setError(t('pasteRefused'));
        return;
      }
      setPasting(false);
    } catch (failure) {
      setError(failureText(failure, t, ts));
      return;
    } finally {
      setBusy(false);
    }
    void refresh().catch(() => {});
  };

  const failed = view?.state === 'failed';
  const stopped = failed || ended;
  return (
    <div className="grid gap-4">
      {failed ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {t('signInFailed', { message: view.error ?? '' })}
        </p>
      ) : ended ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {tc('cause.signInFailed')}
        </p>
      ) : (
        <p role="status" className="m-0 shimmer-text text-body text-muted-foreground">
          {!view?.authUrl
            ? t('starting')
            : view.state === 'exchanging'
              ? t('exchanging')
              : t('waiting')}
        </p>
      )}
      {error ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {error}
        </p>
      ) : null}
      {view?.userCode && !stopped ? (
        <InputCopy
          value={view.userCode}
          label={t('code')}
          labels={{
            copy: t('copy'),
            copied: t('copied'),
            failed: t('copyFailed'),
            copyFailed: t('copyFailed'),
            copyToClipboard: t('copyCode'),
          }}
          className="[&_mark]:text-subtitle [&_mark]:tracking-[0.12em]"
        />
      ) : null}
      {view?.authUrl && !view.userCode && !stopped ? (
        pasting ? (
          <form onSubmit={(event) => void submit(event)} className="flex items-end gap-2">
            <InputGroup className="min-w-0 flex-1">
              <InputField
                index={0}
                label={t('pasteLabel')}
                value={redirect}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                inputMode="url"
                placeholder="http://127.0.0.1:1455/…"
                onChange={setRedirect}
              />
            </InputGroup>
            <Button type="submit" variant="tertiary" disabled={busy || !redirect.trim()}>
              {t('paste')}
            </Button>
          </form>
        ) : (
          <Button
            variant="ghost"
            size="compact"
            className="justify-self-start text-muted-foreground"
            onClick={() => setPasting(true)}
          >
            {t('pasteToggle')}
          </Button>
        )
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {back}
        {stopped ? (
          <Button variant="primary" loading={starting} onClick={() => void start()}>
            {t('tryAgain')}
          </Button>
        ) : view?.authUrl ? (
          <Button
            variant="primary"
            render={<a href={view.authUrl} target="_blank" rel="noopener noreferrer" />}
          >
            {t('openSignIn')}
            <ExternalLink aria-hidden />
          </Button>
        ) : (
          <Button variant="primary" loading>
            {t('openSignIn')}
          </Button>
        )}
      </div>
    </div>
  );
}

export function DecisionConnectionDialog({
  providers,
  onClose,
}: {
  providers: DecisionProvider[];
  onClose: () => void;
}) {
  const t = useTranslations('Meetings.judge');
  const add = useTranslations('AddConnection');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, setBusy] = useState(false);
  const confirmLeave = useSettingsForm({
    dirty: !!(draft.key || draft.accountId),
    pending: busy,
    modal: true,
  });
  const selected = providers.find((provider) => provider.provider === selection);
  const search = query.trim().toLowerCase();
  const providerMatches = ({ provider, name }: DecisionProvider) =>
    `${name} ${providerKeywords(provider)}`.toLowerCase().includes(search);
  const preview = ({ models = [] }: DecisionProvider) => {
    const matching = models.filter(({ id, name }) =>
      `${id} ${name}`.toLowerCase().includes(search),
    );
    const names = (matching.length ? matching : models).slice(0, 3).map(({ name }) => name);
    const extra = models.length - names.length;
    return [names.join(' · '), extra ? add('more', { count: extra }) : '']
      .filter(Boolean)
      .join(' ');
  };
  const leave = async (back: boolean) => {
    if (busy || !(await confirmLeave())) return;
    setDraft({});
    if (back) setSelection(null);
    else onClose();
  };
  return (
    <ConnectionSheet
      open
      onOpenChange={(open) => {
        if (!open) void leave(false);
      }}
      face={selected?.provider ?? 'find'}
      title={selected?.name ?? t('addProvider')}
      closeLabel={add('close')}
      focusTitle={!!selected}
      data-settings-sheet
    >
      {selected ? (
        <KeyFace
          key={selected.provider}
          providerId={selected.provider}
          draft={draft}
          onDraft={(change) => setDraft((previous) => ({ ...previous, ...change }))}
          decisionOnly={{ provider: selected, preview: preview(selected) }}
          onBusy={setBusy}
          replacesLogin={false}
          revision={undefined}
          onDone={onClose}
          back={
            <Button
              type="button"
              variant="tertiary"
              disabled={busy}
              onClick={() => void leave(true)}
            >
              <ArrowLeft aria-hidden />
              {add('back')}
            </Button>
          }
        />
      ) : (
        <ConnectionDirectory
          query={query}
          onQueryChange={setQuery}
          onPick={(entry) => setSelection(entry.id)}
          labels={{
            search: t('searchProviders'),
            directory: t('providers'),
            noMatch: (query) => add('noMatch', { query }),
          }}
          entries={[...providers]
            .sort(
              (a, b) =>
                Number(providerMatches(b)) - Number(providerMatches(a)) ||
                a.name.localeCompare(b.name),
            )
            .map((item) => {
              const logo = providerMark(item.provider);
              const models = item.models ?? [];
              return {
                id: item.provider,
                name: item.name,
                ...(logo ? { logo } : {}),
                description: preview(item),
                keywords: [
                  providerKeywords(item.provider),
                  ...models.flatMap((m) => [m.id, m.name]),
                ].join(' '),
                ...(item.dedicated ? { trailing: <ConnectedMark label={add('connected')} /> } : {}),
              };
            })}
        />
      )}
    </ConnectionSheet>
  );
}

function KeyFace({
  providerId,
  draft,
  onDraft,
  supportsDecisions,
  decisionOnly,
  onBusy,
  replacesLogin,
  revision,
  onTyped,
  onDone,
  back,
}: {
  providerId: string;
  draft: Draft;
  onDraft: (change: Draft) => void;
  supportsDecisions?: boolean;
  decisionOnly?: { provider: DecisionProvider; preview: string };
  onBusy?: (busy: boolean) => void;
  replacesLogin: boolean;
  revision: string | undefined;
  onTyped?: (typed: boolean) => void;
  onDone: (decisionsOnly: boolean) => void;
  back: ReactNode;
}) {
  const t = useTranslations('AddConnection');
  const judge = useTranslations('Meetings.judge');
  const ts = useTranslations('SettingsDialog');
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  const decisionsOnly = !!decisionOnly || draft.decisionsOnly === true;
  const cloudflare = decisionsOnly && providerId === 'cloudflare-workers-ai';
  const accountId = cloudflare ? draft.accountId?.trim() : undefined;
  const runTask = useSettingsTask(`${decisionsOnly ? 'decision-key' : 'api-key'}:${providerId}`);
  const key = draft.key ?? '';
  const setKey = (key: string) => onDraft({ key });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => onTyped?.(Boolean(key || draft.accountId)), [key, draft.accountId, onTyped]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = key.trim();
    if (!value || !models || busy) return;
    setBusy(true);
    onBusy?.(true);
    setError(null);
    try {
      await runTask(async () => {
        if (decisionsOnly)
          return models.setDecisionKey(providerId, {
            key: value,
            ...(accountId ? { accountId } : {}),
          });
        try {
          return await models.setApiKey(providerId, value, revision);
        } catch (failure) {
          if (!conflicted(failure)) throw failure;
          // Something else was saved since: the key goes onto the config as it is now.
          return await models.setApiKey(providerId, value, (await models.config()).revision);
        }
      });
      onDraft({ key: '', accountId: '' });
      await refresh().catch(() => {});
      onDone(decisionsOnly);
    } catch (failure) {
      // A key the server answered about leaves the page; one that never reached it stays to
      // send again.
      if (decisionsOnly || failure instanceof ApiError) onDraft({ key: '', accountId: '' });
      // The server's own reason, such as a provider that needs more than a key.
      setError(decisionsOnly ? t('decisionFailed') : failureText(failure, t, ts));
      return;
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      {decisionOnly ? (
        <div className="grid gap-1.5">
          <p className="m-0 text-body">{t('decisionHint')}</p>
          <p className="m-0 text-caption text-muted-foreground wrap-anywhere">
            {decisionOnly.preview}
          </p>
        </div>
      ) : supportsDecisions || decisionsOnly ? (
        <div className="grid gap-1.5">
          <Tabs
            value={decisionsOnly ? 'decisions' : 'chat'}
            onValueChange={(value) => {
              onDraft({ decisionsOnly: value === 'decisions' });
              setError(null);
            }}
          >
            <TabsList aria-label={t('keyScope')} className="w-full">
              <TabItem value="chat" label={t('chatKey')} className="flex-1" disabled={busy} />
              <TabItem
                value="decisions"
                label={t('decisionKey')}
                className="flex-1"
                disabled={busy}
              />
            </TabsList>
          </Tabs>
          <p className="m-0 pl-2.5 text-caption text-muted-foreground">
            {t(decisionsOnly ? 'decisionHint' : replacesLogin ? 'replaceLoginHint' : 'chatKeyHint')}
          </p>
        </div>
      ) : null}
      {cloudflare ? (
        <DecisionAccountInput
          value={draft.accountId ?? ''}
          disabled={busy}
          onChange={(accountId) => onDraft({ accountId })}
        />
      ) : null}
      <ApiKeyInput kitLabel value={key} disabled={busy} onChange={setKey} />
      {error ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {back}
        <Button type="submit" variant="primary" loading={busy} disabled={!key.trim()}>
          {decisionOnly
            ? judge(decisionOnly.provider.dedicated ? 'replaceKey' : 'saveKey')
            : t('connect')}
        </Button>
      </div>
    </form>
  );
}

function AddressFace({
  endpoint,
  draft,
  onDraft,
  editing,
  config,
  providers,
  takenIds,
  onTyped,
  onPending,
  onSavedNew,
  onDone,
  back,
}: {
  endpoint: EndpointConfig | null;
  draft: Draft;
  onDraft: (change: Draft) => void;
  editing: boolean;
  config: ModelConfig | null;
  providers: ProviderAuthView[];
  takenIds: string[];
  onTyped: (typed: boolean) => void;
  onPending: (work: Promise<void>) => void;
  onSavedNew: (id: string) => void;
  onDone: (id: string) => void;
  back: ReactNode;
}) {
  const t = useTranslations('AddConnection');
  const ts = useTranslations('SettingsDialog');
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  const runTask = useSettingsTask('endpoint');
  const name = draft.name ?? endpoint?.name ?? '';
  const address = draft.address ?? endpoint?.baseUrl ?? '';
  const access = draft.access ?? endpoint?.access ?? 'api_key';
  const key = draft.key ?? '';
  const setName = (value: string) => onDraft({ name: value });
  const setAddress = (value: string) => onDraft({ address: value });
  const setAccess = (value: EndpointConfig['access']) => onDraft({ access: value });
  const setKey = (value: string) => onDraft({ key: value });
  const [invalid, setInvalid] = useState(false);
  const [keyMissing, setKeyMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The endpoint this face saved, before the parent's config has caught up with it.
  const saved = useRef<{ endpoint: EndpointConfig; revision: string } | null>(null);
  // Typed input is whatever differs from the endpoint as saved, and a typed key.
  const kept = saved.current?.endpoint ?? endpoint;
  const stored = providers.find((entry) => entry.providerId === kept?.id);
  const keySaved = Boolean(
    kept &&
      stored?.signedIn &&
      stored.method === 'api_key' &&
      !stored.endpointChanged &&
      addressUrl(address)?.origin === new URL(kept.baseUrl).origin,
  );
  const typed =
    name !== (kept?.name ?? '') ||
    address !== (kept?.baseUrl ?? '') ||
    access !== (kept?.access ?? 'api_key') ||
    Boolean(key);
  useEffect(() => onTyped(typed), [typed, onTyped]);

  /** Saves the address onto `onto`, sends a typed key and fetches the model list. */
  const connect = async (onto: ModelConfig) => {
    if (!models) return;
    const baseUrl = address.trim();
    const label = name.trim() || new URL(baseUrl).host;
    const current =
      (saved.current &&
        onto.modelProviders.find((entry) => entry.id === saved.current?.endpoint.id)) ??
      saved.current?.endpoint ??
      endpoint;
    const known = Boolean(current && onto.modelProviders.some((entry) => entry.id === current.id));
    let revision = known || !saved.current ? onto.revision : saved.current.revision;
    const next: EndpointConfig = current
      ? { ...current, name: label, baseUrl, access }
      : {
          id: endpointIdFor(label, [...takenIds, ...onto.modelProviders.map((entry) => entry.id)]),
          name: label,
          baseUrl,
          access,
          models: [],
        };
    const differs =
      !current ||
      current.name !== next.name ||
      current.baseUrl !== next.baseUrl ||
      current.access !== next.access;
    if (differs) {
      const others = onto.modelProviders.filter((entry) => entry.id !== next.id);
      const result = await models.saveConfig({
        revision,
        modelProfiles: onto.modelProfiles,
        modelProviders: [...others, next],
      });
      revision = result.revision;
      saved.current = { endpoint: next, revision };
      if (!endpoint) onSavedNew(next.id);
    }
    const typedKey = key.trim();
    if (access === 'api_key' && typedKey) {
      await models.setApiKey(next.id, typedKey, revision);
      setKey('');
    }
    const fetched = await models.refreshEndpointModels(next.id, revision);
    await refresh().catch(() => {});
    if (fetched.kind === 'connected') onDone(next.id);
    else if (fetched.kind === 'authentication' && access === 'none') setError(t('fetch.needsKey'));
    else setError(t(`fetch.${fetched.kind}`));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!models || !config || busy) return;
    if (!addressUrl(address)) {
      setInvalid(true);
      return;
    }
    if (access === 'api_key' && !key.trim() && !keySaved) {
      setKeyMissing(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const work = runTask(async () => {
        try {
          await connect(config);
        } catch (failure) {
          if (!conflicted(failure)) throw failure;
          // Something else was saved since: the address goes onto the config as it is now.
          await connect(await models.config());
        }
      });
      onPending(work);
      await work;
    } catch (failure) {
      // A key the server answered about leaves the page; one that never reached it stays.
      if (failure instanceof ApiError) setKey('');
      setError(failureText(failure, t, ts));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="grid gap-4">
      <InputGroup className="grid w-full gap-3">
        <InputField
          index={0}
          label={t('name')}
          value={name}
          disabled={busy}
          placeholder={t('namePlaceholder')}
          autoComplete="off"
          onChange={setName}
        />
        <InputField
          index={1}
          label={t('addressField')}
          value={address}
          disabled={busy}
          placeholder="http://127.0.0.1:11434/v1"
          autoComplete="off"
          spellCheck={false}
          inputMode="url"
          className="[&_input]:font-mono"
          {...(invalid ? { error: t('addressInvalid') } : {})}
          onChange={(value) => {
            setAddress(value);
            setInvalid(false);
          }}
        />
      </InputGroup>
      <Tabs
        value={access}
        onValueChange={(value) => {
          setAccess(value as EndpointConfig['access']);
          setError(null);
          setKeyMissing(false);
          // No key: a key typed for it does not stay behind.
          if (value === 'none') setKey('');
        }}
        className="w-full"
      >
        <TabsList aria-label={t('access')} className="w-full">
          <TabItem value="api_key" label={t('accessKey')} className="flex-1" disabled={busy} />
          <TabItem value="none" label={t('accessNone')} className="flex-1" disabled={busy} />
        </TabsList>
      </Tabs>
      {access === 'api_key' ? (
        <ApiKeyInput
          kitLabel
          value={key}
          disabled={busy}
          {...(keySaved ? { placeholder: t('keepKey') } : {})}
          {...(keyMissing ? { error: t('keyRequired') } : {})}
          onChange={(value) => {
            setKey(value);
            setKeyMissing(false);
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-body text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {back ?? <span />}
        <Button type="submit" variant="primary" loading={busy} disabled={!address.trim()}>
          {editing ? t('save') : t('connect')}
        </Button>
      </div>
    </form>
  );
}
