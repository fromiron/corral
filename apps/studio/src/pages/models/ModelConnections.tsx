import {
  ApiError,
  type CatalogProvider,
  type ModelConfig,
  type ModelContextWindow,
  type ModelProfileView,
  type ProviderAuthView,
  type SourcedValue,
} from '@corral/client';
import { readableModelName } from '@corral/core';
import {
  Button,
  type Connection,
  Connections,
  cn,
  fontWeights,
  InputField,
  InputGroup,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ModelFavoriteButton,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  providerMark,
  Switch,
} from '@corral/react/components';
import { Brain, Ellipsis, ImageIcon, RefreshCw, Search } from '@corral/react/icons';
import { type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { parseContextWindow } from '../../workbench/contextWindowText.ts';
import { useModelFavorites } from '../../workbench/modelFavorites.ts';
import { useModelSettingsRefresh } from '../../workbench/modelSettings.tsx';
import { withProfileWindow } from '../../workbench/profileWindow.ts';
import { useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { SettingsTaskPending } from '../../workbench/settingsTasks.ts';
import { AddConnectionDialog, type AddConnectionStart } from './AddConnectionDialog.tsx';
import { useExternalAgentConnections } from './ExternalAgentsSettings.tsx';
import { ModelCatalogDialog } from './ModelCatalogDialog.tsx';
import {
  type ConnectionAction,
  connectionModels,
  connectionState,
  MODEL_FILTER_THRESHOLD,
  sortConnections,
} from './modelConnections.ts';
import { ProviderQuotaDetails } from './ProviderQuotaDetails.tsx';

/** Rows drawn at first; scrolling near the end draws the next ones. */
const PAGE = 60;

export function ModelConnections({
  providers,
  catalog,
  profiles,
  config,
}: {
  providers: ProviderAuthView[];
  catalog: CatalogProvider[];
  profiles: ModelProfileView[];
  config: ModelConfig | null;
}) {
  const t = useTranslations('Connections');
  const ts = useTranslations('SettingsDialog');
  const { models } = useServices();
  const refresh = useModelSettingsRefresh();
  const runTask = useSettingsTask('model-connections');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState<AddConnectionStart | null>(null);
  const [catalogView, setCatalogView] = useState<'show' | 'refresh' | null>(null);
  const agents = useExternalAgentConnections((query) =>
    setAdding({ face: 'registry', ...(query ? { query } : {}) }),
  );
  // Each row acts on its own: one row's action neither blocks nor frees another's.
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});

  const act = async (providerId: string, action: () => Promise<unknown>) => {
    setBusy((all) => new Set(all).add(providerId));
    setErrors(({ [providerId]: _, ...rest }) => rest);
    try {
      await runTask(action, providerId);
    } catch (failure) {
      if (conflicted(failure)) await refresh().catch(() => {});
      setErrors((all) => ({
        ...all,
        [providerId]:
          failure instanceof SettingsTaskPending
            ? ts('pending')
            : t('failed', {
                message: failure instanceof Error ? failure.message : String(failure),
              }),
      }));
      return;
    } finally {
      setBusy((all) => {
        const next = new Set(all);
        next.delete(providerId);
        return next;
      });
    }
    // Done; a list that fails to load after it does not undo that.
    await refresh().catch(() => {});
  };
  const conflicted = (failure: unknown) =>
    failure instanceof ApiError && failure.code === 'REVISION_CONFLICT';
  const refreshModels = (provider: ProviderAuthView) =>
    config &&
    models &&
    act(provider.providerId, async () => {
      try {
        return await models.refreshEndpointModels(provider.providerId, config.revision);
      } catch (failure) {
        if (!conflicted(failure)) throw failure;
        return await models.refreshEndpointModels(
          provider.providerId,
          (await models.config()).revision,
        );
      }
    });
  const saveContextWindow = (
    provider: ProviderAuthView,
    model: string,
    contextWindow: number | null,
    profile: string | null,
  ) =>
    config &&
    models &&
    act(provider.providerId, async () => {
      const save = (current: ModelConfig) =>
        profile
          ? models.saveConfig(withProfileWindow(current, profile, contextWindow))
          : models.setModelContextWindow({
              revision: current.revision,
              provider: provider.providerId,
              model,
              contextWindow,
            });
      try {
        return await save(config);
      } catch (failure) {
        if (!conflicted(failure)) throw failure;
        return await save(await models.config());
      }
    });
  const run = (provider: ProviderAuthView, action: ConnectionAction) => {
    if (action === 'retry') return void refreshModels(provider);
    if (provider.endpoint) return setAdding({ face: 'address', providerId: provider.providerId });
    setAdding({
      face: 'connect',
      providerId: provider.providerId,
      ...(action === 'enterKeyAgain' ? { method: 'apiKey' as const } : {}),
    });
  };
  const removeEndpoint = (provider: ProviderAuthView) => {
    if (!config || !models) return;
    const users = config.modelProfiles.filter((p) => p.provider === provider.providerId);
    if (users.length) {
      setErrors((all) => ({
        ...all,
        [provider.providerId]: t('usedBy', { profiles: users.map((p) => p.id).join(', ') }),
      }));
      return;
    }
    void act(provider.providerId, async () => {
      // The config goes first, checked against the revision shown; only once it is saved does
      // the key go (the server removes a key left for a removed endpoint).
      await models.saveConfig({
        revision: config.revision,
        modelProfiles: config.modelProfiles,
        modelProviders: config.modelProviders.filter((e) => e.id !== provider.providerId),
      });
      if (provider.method === 'api_key' && provider.source === 'corral')
        await models.logout(provider.providerId);
    });
  };

  const rows: Connection[] = sortConnections(providers).map((provider) => {
    const state = connectionState(provider);
    // A connection listed only because profiles point at it, with no models of its own to show.
    const users = (config?.modelProfiles ?? []).filter((p) => p.provider === provider.providerId);
    const line =
      state.kind === 'connected'
        ? state.count === 0 &&
          users.length &&
          !profiles.some((view) => view.provider === provider.providerId && view.disabled)
          ? t('usedBy', { profiles: users.map((p) => p.id).join(', ') })
          : t('summary', {
              method: t(`method.${state.method}`),
              models: t('models', { count: state.count }),
            })
        : t(`cause.${state.cause}`);
    const action = state.kind === 'action' ? state.action : null;
    const logo = providerMark(provider.providerId);
    const working = busy.has(provider.providerId);
    return {
      id: provider.providerId,
      name: provider.name,
      ...(logo ? { logo } : {}),
      // The state stays the provider's own while an action runs; the action shows it is busy.
      status: state.kind === 'connected' ? 'connected' : state.status,
      line,
      action: action
        ? {
            label: t(`action.${action}`),
            name: t('actionNamed', { action: t(`action.${action}`), name: provider.name }),
            loading: working,
            run: () => run(provider, action),
          }
        : null,
      details: (
        <ConnectionDetails
          provider={provider}
          catalog={catalog}
          profiles={profiles}
          config={config}
          quota={
            models && (provider.signedIn || state.kind === 'connected')
              ? () => models.providerQuota(provider.providerId)
              : null
          }
          open={expanded === provider.providerId}
          busy={working}
          error={errors[provider.providerId] ?? null}
          onDisconnect={() =>
            void act(
              provider.providerId,
              () => models?.logout(provider.providerId) ?? Promise.resolve(),
            )
          }
          onRefresh={() => void refreshModels(provider)}
          onEditAddress={() => setAdding({ face: 'address', providerId: provider.providerId })}
          onRemove={() => removeEndpoint(provider)}
          onAvailability={(ids, enabled) => {
            if (config && models)
              void act(provider.providerId, () =>
                models.setModelAvailability({
                  revision: config.revision,
                  provider: provider.providerId,
                  models: ids,
                  enabled,
                }),
              );
          }}
          onContextWindow={(model, value, profile) =>
            void saveContextWindow(provider, model, value, profile)
          }
          onSignInHere={() =>
            setAdding({ face: 'connect', providerId: provider.providerId, method: 'oauth' })
          }
        />
      ),
    };
  });

  return (
    <section id="models-providers" tabIndex={-1} className="outline-none">
      <Connections
        connections={agents ? [...rows, ...agents.rows] : rows}
        expanded={expanded}
        onExpandedChange={setExpanded}
        titleOutside
        onAdd={() => setAdding({ face: 'find' })}
        addOpen={adding !== null}
        actions={
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-compact"
                  aria-label={t('more')}
                  title={t('more')}
                />
              }
            >
              <Ellipsis aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end" className="w-60">
              <MenuItem onClick={() => setCatalogView('show')}>{t('catalog')}</MenuItem>
              <MenuItem onClick={() => setCatalogView('refresh')}>{t('refreshCatalog')}</MenuItem>
            </MenuPopup>
          </Menu>
        }
        labels={{
          title: t('heading'),
          add: t('add'),
          empty: t('empty'),
          announce: (connection) =>
            connection.status === 'connected'
              ? t('announce.connected', { name: connection.name, models: connection.line })
              : t('announce.needs', { name: connection.name, line: connection.line }),
          removed: (name) => t('announce.removed', { name }),
        }}
      />
      {adding ? (
        <AddConnectionDialog
          open
          onOpenChange={(open) => {
            if (!open) setAdding(null);
          }}
          start={adding}
          providers={providers}
          catalog={catalog}
          config={config}
          profiles={profiles}
          agents={agents}
        />
      ) : null}
      {agents?.editor}
      {catalogView ? (
        <ModelCatalogDialog
          refresh={catalogView === 'refresh'}
          onClose={() => setCatalogView(null)}
        />
      ) : null}
    </section>
  );
}

/** One model of a connection, with the limits the row marks. */
interface ConnectionModel {
  id: string;
  choiceId: string | undefined;
  name: string;
  contextWindow: SourcedValue<number> | null;
  contextSet: number | null;
  contextProfile: string | null;
  reasoning: SourcedValue<string[]> | null;
  imageInput: SourcedValue<boolean> | null;
}

function modelsOf(
  provider: ProviderAuthView,
  catalog: CatalogProvider[],
  profiles: ModelProfileView[],
  windows: readonly ModelContextWindow[],
): ConnectionModel[] {
  const ownModels = profiles.filter((view) => view.provider === provider.providerId);
  const named = new Map(
    ownModels.filter((view) => view.source === 'profile').map((view) => [view.modelId, view]),
  );
  const contextOf = (modelId: string) => {
    const view = named.get(modelId);
    const owner = view?.contextPolicy?.sources.contextWindow === 'profile' ? view : null;
    return {
      contextSet:
        owner?.contextPolicy?.contextWindow ??
        windows.find((entry) => entry.provider === provider.providerId && entry.model === modelId)
          ?.contextWindow ??
        null,
      contextProfile: owner?.profileId ?? null,
    };
  };
  const endpoint = provider.endpoint
    ? catalog.find((entry) => entry.endpoint && entry.providerId === provider.providerId)
    : undefined;
  // The levels a model offers are the server's, read from its model views; none means the
  // provider's own default only.
  const levels = (modelId: string) =>
    ownModels.find((view) => view.modelId === modelId && view.reasoningCapabilities)
      ?.reasoningCapabilities?.levels ?? [];
  if (endpoint)
    return endpoint.models.map((model) => ({
      id: model.id,
      choiceId: ownModels.find((view) => view.modelId === model.id)?.profileId,
      name: model.name,
      contextWindow: model.limits?.contextWindow ?? null,
      ...contextOf(model.id),
      reasoning: model.limits?.reasoning.value
        ? { value: levels(model.id), source: model.limits.reasoning.source }
        : null,
      imageInput: model.limits?.imageInput ?? null,
    }));
  if (!provider.signedIn) return [];
  const out: ConnectionModel[] = [];
  for (const view of connectionModels(ownModels)) {
    const config = { source: 'config' as const };
    const own = view.contextPolicy ? view.contextPolicy.baseContextWindow : view.contextWindow;
    out.push({
      id: view.modelId,
      choiceId: view.profileId,
      name: readableModelName(view),
      contextWindow: own !== null ? { value: own, ...config } : null,
      ...contextOf(view.modelId),
      reasoning: view.reasoningCapabilities?.levels.length
        ? { value: view.reasoningCapabilities.levels, ...config }
        : view.reasoning
          ? { value: [], ...config }
          : null,
      imageInput: view.imageInput != null ? { value: view.imageInput, ...config } : null,
    });
  }
  return out;
}

/** 128k, 1M: a context window at a glance. */
function shortTokens(count: number) {
  if (count >= 1_000_000) {
    const m = count / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  return `${Math.round(count / 1000)}k`;
}

function ConnectionDetails({
  provider,
  catalog,
  profiles,
  config,
  quota,
  open,
  busy,
  error,
  onDisconnect,
  onRefresh,
  onEditAddress,
  onRemove,
  onContextWindow,
  onAvailability,
  onSignInHere,
}: {
  provider: ProviderAuthView;
  catalog: CatalogProvider[];
  profiles: ModelProfileView[];
  config: ModelConfig | null;
  quota: (() => Promise<import('@corral/contracts').ProviderQuotaSnapshot>) | null;
  /** The row is expanded; folding it clears its filter. */
  open: boolean;
  busy: boolean;
  error: string | null;
  onDisconnect: () => void;
  onRefresh: () => void;
  onEditAddress: () => void;
  onRemove: () => void;
  onContextWindow: (model: string, contextWindow: number | null, profile: string | null) => void;
  onAvailability: (ids: string[], enabled: boolean) => void;
  onSignInHere: () => void;
}) {
  const t = useTranslations('Connections');
  const tm = useTranslations('Models');
  const tq = useTranslations('Reasoning');
  const { favorites, toggleFavorite, favorite } = useModelFavorites();
  const windows = config?.modelContextWindows;
  const list = useMemo(
    () => modelsOf(provider, catalog, profiles, windows ?? []),
    [provider, catalog, profiles, windows],
  );
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [focusAt, setFocusIndex] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  // The filter is there only for a long list and only while the row is open.
  const filtering = list.length > MODEL_FILTER_THRESHOLD;
  if (query && (!open || !filtering)) {
    setQuery('');
    setShown(PAGE);
    setFocusIndex(0);
  }
  const q = filtering ? query.trim().toLowerCase() : '';
  const matches = q
    ? list.filter((model) =>
        q.split(/\s+/).every((word) => `${model.name} ${model.id}`.toLowerCase().includes(word)),
      )
    : list;
  const drawn = matches.slice(0, shown);
  const off = new Set(
    config?.disabledModels
      ?.filter((entry) => entry.provider === provider.providerId)
      .map((entry) => entry.model),
  );
  const enabledCount = matches.filter((item) => !off.has(item.id)).length;
  const setAll = (enabled: boolean) =>
    onAvailability(
      matches.filter((item) => off.has(item.id) === enabled).map((item) => item.id),
      enabled,
    );
  // If the list shrinks, keep the active row within it.
  const focusIndex = Math.min(focusAt, Math.max(0, drawn.length - 1));
  const users = (config?.modelProfiles ?? []).filter((p) => p.provider === provider.providerId);
  const own =
    provider.source === 'corral' && (provider.method === 'oauth' || provider.method === 'api_key');
  const borrowed = provider.source === 'codex-cli';

  const withSource = (text: string, value: SourcedValue<unknown> | null) =>
    value && value.source !== 'config'
      ? t('withSource', { value: text, source: t(`source.${value.source}`) })
      : text;
  // Tab visits controls in the active row. Arrows keep the same control on the next row.
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    const next =
      e.key === 'ArrowDown'
        ? focusIndex + 1
        : e.key === 'ArrowUp'
          ? focusIndex - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? matches.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    const index = Math.max(0, Math.min(matches.length - 1, next));
    if (index >= shown) setShown(index + PAGE);
    setFocusIndex(index);
    const target = (e.target as HTMLElement).closest('[role="switch"]')
      ? '[role="switch"]'
      : (e.target as HTMLElement).closest('[data-model-favorite]')
        ? '[data-model-favorite]'
        : '[data-mark="context"]';
    requestAnimationFrame(() => {
      const row = listRef.current?.children[index];
      const action = row?.querySelector<HTMLElement>(target);
      const fallback = row?.querySelector<HTMLElement>('[role="switch"]');
      (action && !action.matches(':disabled') ? action : fallback)?.focus();
    });
  };

  return (
    <div className="grid gap-3" aria-busy={busy || undefined}>
      {provider.signedIn &&
        provider.method === 'oauth' &&
        !provider.endpoint &&
        (provider.providerId === 'openai' || provider.providerId === 'openai-codex') && (
          <p className="m-0 pt-1 text-caption text-muted-foreground">{t('piSubscriptionModels')}</p>
        )}
      {borrowed && !provider.permissionsOk ? (
        <p role="alert" className="m-0 text-caption text-warning">
          {tm('codexPermissions')}
        </p>
      ) : null}
      {filtering ? (
        <InputGroup className="w-full">
          <InputField
            index={0}
            label={t('filter')}
            labelHidden
            icon={Search}
            placeholder={t('filter')}
            value={query}
            onChange={(value) => {
              setQuery(value);
              setShown(PAGE);
              setFocusIndex(0);
            }}
            autoComplete="off"
          />
        </InputGroup>
      ) : null}
      {matches.length && config ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="mr-auto text-caption tabular-nums text-muted-foreground">
            {t('enabledCount', { count: enabledCount, total: matches.length })}
          </span>
          <Button
            variant="ghost"
            size="compact"
            disabled={busy || enabledCount === matches.length}
            onClick={() => setAll(true)}
          >
            {t(q ? 'enableMatches' : 'enableAll')}
          </Button>
          <Button
            variant="ghost"
            size="compact"
            disabled={busy || enabledCount === 0}
            onClick={() => setAll(false)}
          >
            {t(q ? 'disableMatches' : 'disableAll')}
          </Button>
        </div>
      ) : null}
      {list.length ? (
        <ul
          ref={listRef}
          aria-label={t('modelList', { name: provider.name })}
          className="@container/models m-0 grid max-h-[22rem] min-w-0 grid-cols-1 list-none overflow-y-auto overscroll-contain p-0"
          onKeyDown={onListKey}
          onScroll={(event) => {
            const el = event.currentTarget;
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && shown < matches.length)
              setShown(shown + PAGE);
          }}
        >
          {drawn.map((model, index) => {
            const choiceId = model.choiceId;
            const starred = !!choiceId && favorites.includes(choiceId);
            const context = model.contextWindow;
            const inEffect = model.contextSet ?? context?.value ?? null;
            const reasoning = model.reasoning;
            const levels = reasoning?.value.length
              ? t('reasoning', {
                  levels: reasoning.value.map((level) => tq(`level.${level}`)).join(', '),
                })
              : t('reasoningOn');
            return (
              <li
                key={model.id}
                className={cn(
                  'flex min-h-8 min-w-0 items-center gap-2 py-1 text-body @max-[27rem]/models:flex-wrap @max-[27rem]/models:gap-x-1 @max-[27rem]/models:gap-y-0',
                  index > 0 && 'border-t border-border',
                )}
              >
                <span
                  title={model.name}
                  className={cn(
                    'min-w-0 flex-1 truncate @max-[27rem]/models:basis-full',
                    off.has(model.id) ? 'text-muted-foreground' : 'text-foreground',
                  )}
                >
                  {model.name}
                </span>{' '}
                {/* Fixed slots keep each mark in its own column down the list. */}
                <span className="flex shrink-0 items-center gap-2 text-caption text-muted-foreground tabular-nums @max-[27rem]/models:mr-auto @max-[27rem]/models:gap-1">
                  {inEffect !== null ? (
                    <ContextWindowMark
                      name={model.name}
                      set={model.contextSet}
                      own={context?.value ?? null}
                      label={withSource(
                        model.contextSet !== null && context
                          ? t('contextSet', { value: model.contextSet, own: context.value })
                          : t('context', { value: inEffect }),
                        context,
                      )}
                      text={shortTokens(inEffect)}
                      disabled={busy || !config}
                      tabIndex={index === focusIndex ? 0 : -1}
                      onFocus={() => setFocusIndex(index)}
                      onSave={(value) => onContextWindow(model.id, value, model.contextProfile)}
                    />
                  ) : (
                    <span aria-hidden className="w-12" />
                  )}
                  {reasoning ? (
                    <span
                      data-mark="reasoning"
                      title={withSource(levels, reasoning)}
                      className="inline-flex"
                    >
                      <Brain aria-hidden className="size-3.5" strokeWidth={1.5} />
                      <span className="sr-only">{levels}</span>
                    </span>
                  ) : (
                    <span aria-hidden className="size-3.5" />
                  )}
                  {model.imageInput?.value ? (
                    <span
                      data-mark="image"
                      title={withSource(t('image'), model.imageInput)}
                      className="inline-flex"
                    >
                      <ImageIcon aria-hidden className="size-3.5" strokeWidth={1.5} />
                      <span className="sr-only">{t('image')}</span>
                    </span>
                  ) : (
                    <span aria-hidden className="size-3.5" />
                  )}
                </span>{' '}
                {choiceId ? (
                  <ModelFavoriteButton
                    label={favorite(model.name, starred)}
                    starred={starred}
                    disabled={!starred && off.has(model.id)}
                    tabIndex={index === focusIndex ? 0 : -1}
                    onFocus={() => setFocusIndex(index)}
                    onClick={() => toggleFavorite(choiceId)}
                  />
                ) : null}
                {config ? (
                  <Switch
                    size="compact"
                    className="shrink-0 px-1"
                    label={t('useModel', { model: model.name })}
                    labelHidden
                    tabIndex={index === focusIndex ? 0 : -1}
                    onFocus={() => setFocusIndex(index)}
                    checked={!off.has(model.id)}
                    disabled={busy}
                    onToggle={() => onAvailability([model.id], off.has(model.id))}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {filtering && q && !matches.length ? (
        <p className="m-0 text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {t('noMatch', { query: query.trim() })}
        </p>
      ) : null}
      {!provider.signedIn && users.length ? (
        <p className="m-0 text-caption text-muted-foreground">
          {t('usedBy', { profiles: users.map((p) => p.id).join(', ') })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-caption text-destructive">
          {error}
        </p>
      ) : null}
      {quota ? (
        <ProviderQuotaDetails
          key={`${provider.providerId}:${provider.method}:${provider.source}:${provider.endpoint}:${provider.quotaRevision}`}
          read={quota}
        />
      ) : null}
      {provider.endpoint || (borrowed && provider.methods.oauth) || (own && provider.signedIn) ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-border pt-2.5">
          {provider.endpoint ? (
            <span
              className="mr-auto min-w-0 truncate font-mono text-caption text-muted-foreground"
              style={{ fontVariationSettings: fontWeights.normal }}
            >
              {provider.endpoint}
            </span>
          ) : (
            <span className="mr-auto" />
          )}
          {provider.endpoint ? (
            <>
              <Button
                variant="tertiary"
                size="compact"
                disabled={busy || !config}
                onClick={onRefresh}
              >
                <RefreshCw aria-hidden />
                {t('refreshModels')}
              </Button>
              <Button variant="tertiary" size="compact" disabled={busy} onClick={onEditAddress}>
                {t('editAddress')}
              </Button>
            </>
          ) : null}
          {borrowed && provider.methods.oauth ? (
            <Button variant="tertiary" size="compact" disabled={busy} onClick={onSignInHere}>
              {t('signInHere')}
            </Button>
          ) : null}
          {own && provider.signedIn ? (
            <Button
              variant="tertiary"
              size="compact"
              disabled={busy}
              aria-label={t('disconnectNamed', { name: provider.name })}
              onClick={onDisconnect}
            >
              {t('disconnect')}
            </Button>
          ) : null}
          {provider.endpoint ? (
            <Button
              variant="ghost"
              tone="destructive"
              size="compact"
              disabled={busy || !config}
              aria-label={t('removeNamed', { name: provider.name })}
              onClick={onRemove}
            >
              {t('remove')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function ContextWindowMark({
  name,
  set,
  own,
  label,
  text,
  disabled,
  tabIndex,
  onFocus,
  onSave,
}: {
  name: string;
  set: number | null;
  own: number | null;
  label: string;
  text: string;
  disabled: boolean;
  tabIndex: number;
  onFocus: () => void;
  onSave: (contextWindow: number | null) => void;
}) {
  const t = useTranslations('Connections');
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const field = t('contextField', { model: name });
  const finish = (value: number | null) => {
    setOpen(false);
    if (value !== set) onSave(value);
  };
  const save = () => {
    if (!draft.trim()) return finish(null);
    const value = parseContextWindow(draft);
    if (value === 'invalid') return setInvalid(true);
    finish(value);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        setDraft(set === null ? '' : String(set));
        setInvalid(false);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="compact"
            data-mark="context"
            data-state={set === null ? 'own' : 'set'}
            title={label}
            aria-label={label}
            disabled={disabled}
            tabIndex={tabIndex}
            onFocus={onFocus}
            className={cn(
              'h-6 w-12 shrink-0 justify-end px-1 tabular-nums',
              set === null ? 'text-muted-foreground' : 'text-foreground',
            )}
          />
        }
      >
        {text}
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" padding="compact" aria-label={field}>
        <form
          className="flex items-start gap-2 p-1"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <InputGroup size="compact" className="w-36">
            <InputField
              index={0}
              label={field}
              labelHidden
              value={draft}
              onChange={(value) => {
                setDraft(value);
                setInvalid(false);
              }}
              placeholder={own === null ? undefined : format.number(own)}
              inputMode="numeric"
              autoComplete="off"
              {...(invalid ? { error: t('contextInvalid') } : {})}
            />
          </InputGroup>
          <Button type="submit" size="compact">
            {t('contextSave')}
          </Button>
          {set !== null ? (
            <Button type="button" variant="tertiary" size="compact" onClick={() => finish(null)}>
              {t('contextClear')}
            </Button>
          ) : null}
        </form>
      </PopoverPopup>
    </Popover>
  );
}
