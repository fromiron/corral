import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endpointProvider, memoryChannelPair, PiAgentAdapter, runWorker } from '@corral/adapter-pi';
import type { LspQuery } from '@corral/contracts';
import {
  createAssistantMessageEventStream,
  createFauxCore,
  createModels,
  createProvider,
  envApiKeyAuth,
  fauxAssistantMessage,
  fauxToolCall,
  type JsonObject,
  type OAuthAuth,
} from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { typesafeProvider } from '@earendil-works/pi-ai/providers/typesafe';
import type { LiveModels } from './app.ts';
import { FileCredentialStore, LayeredCredentialStore } from './models/index.ts';

// OpenAI as pi-ai sees it, with a sign-in flow and models that never touch the network. The
// server tests and the E2E harness use it to exercise sign-in, refresh and live runs.

export const FAKE_REDIRECT_OK = 'http://127.0.0.1:1455/auth/callback?code=ok&state=s1';
export const FAKE_REDIRECT_BAD = 'http://127.0.0.1:1455/auth/callback?code=bad&state=s1';
/** The access token in the fake Codex CLI login (a JWT; the page must never show it). */
export const FAKE_CODEX_ACCESS = fakeJwt(Math.floor(Date.UTC(2099, 0, 1) / 1000));

function fakeJwt(exp: number): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ exp, 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-test' } })}.sig`;
}

export const FAKE_PROFILES = [
  { id: 'model-a', provider: 'openai', model: 'gpt-test-a' },
  { id: 'model-b', provider: 'openai', model: 'gpt-test-b' },
];

export function fakeOpenAI(
  options: {
    env?: Record<string, string>;
    configDir?: string;
    /** Also lay a Codex CLI login under the config directory, read only. */
    codexLogin?: { mode?: number };
    /** Label the models as the Responses API, so they report reasoning levels. */
    reasoningApi?: boolean;
    imageInput?: boolean;
    /** Deterministic slow streaming for cancellation and follow-scroll browser tests. */
    tokensPerSecond?: number;
    finishHostResponseAfterAbort?: boolean;
    titleFromRequest?: boolean;
    /**
     * Model metadata requests (endpoint `/models`, models.dev). By default only this computer is
     * reached: a test endpoint on 127.0.0.1 answers, anything else fails as offline.
     */
    fetch?: typeof fetch;
  } = {},
) {
  const seen = {
    deviceIds: [] as (string | undefined)[],
    agentNames: [] as (string | undefined)[],
    refreshes: 0,
    tokens: [] as (string | undefined)[],
    /** Requests the host made itself (drafts), not a worker. */
    hostRequests: [] as { model: string; maxTokens: number | undefined; text: string }[],
  };
  const oauth: OAuthAuth = {
    name: 'OpenAI (ChatGPT subscription)',
    isSubscription: true,
    loginLabel: 'Sign in with ChatGPT',
    async login(interaction, loginOptions) {
      seen.deviceIds.push(loginOptions?.getDeviceId?.());
      seen.agentNames.push(loginOptions?.agentName);
      interaction.notify({ type: 'auth_url', url: 'https://auth.example.test/authorize?state=s1' });
      const redirect = await interaction.prompt({
        type: 'manual_code',
        message: 'Paste the redirect URL',
        signal: interaction.signal,
      });
      if (!redirect.includes('code=ok')) {
        throw new Error('OpenAI OAuth token request failed (400): {"refresh_token":"leaked-body"}');
      }
      return {
        type: 'oauth',
        access: 'access-1-secret',
        refresh: 'refresh-1-secret',
        expires: Date.now() + 3_600_000,
      };
    },
    async refresh() {
      seen.refreshes += 1;
      return {
        type: 'oauth',
        access: `access-${seen.refreshes + 1}-secret`,
        refresh: 'refresh-2-secret',
        expires: Date.now() + 3_600_000,
      };
    },
    async toAuth(credential) {
      return { apiKey: credential.access };
    },
  };
  const faux = createFauxCore({
    provider: 'openai',
    tokensPerSecond: options.tokensPerSecond,
    ...(options.reasoningApi ? { api: 'openai-responses' } : {}),
    models: [
      {
        input: options.imageInput ? ['text', 'image'] : ['text'],
        id: 'gpt-test-a',
        name: 'Test A',
        reasoning: true,
        contextWindow: 128000,
        maxTokens: 500,
      },
      { id: 'gpt-test-b', name: 'Test B' },
      { id: 'gpt-test-b-api-only', name: 'Test B (API only)' },
    ],
  });
  const titles = createFauxCore({ provider: 'openai', models: faux.models });
  const configDir = options.configDir ?? mkdtempSync(join(tmpdir(), 'corral-config-'));
  const own = new FileCredentialStore(configDir);
  const codexPath = join(configDir, 'codex', 'auth.json');
  if (options.codexLogin) {
    mkdirSync(join(configDir, 'codex'), { recursive: true });
    writeFileSync(
      codexPath,
      JSON.stringify({
        auth_mode: 'chatgpt',
        OPENAI_API_KEY: null,
        tokens: {
          id_token: 'codex-id-secret',
          access_token: FAKE_CODEX_ACCESS,
          refresh_token: 'codex-refresh-secret',
          account_id: 'acct-test',
        },
        last_refresh: '2026-10-16T00:00:00Z',
      }),
      { mode: options.codexLogin.mode ?? 0o600 },
    );
  }
  // The fake provider is `openai`, so the borrowed login serves it here.
  const credentials = new LayeredCredentialStore(own, codexPath, 'openai');
  const models = createModels({
    credentials,
    authContext: { env: async (name) => options.env?.[name], fileExists: async () => false },
  });
  models.setProvider(
    createProvider({
      id: 'openai',
      name: 'OpenAI',
      auth: { apiKey: envApiKeyAuth('OpenAI API key', ['OPENAI_API_KEY']), oauth },
      models: faux.models,
      api: {
        stream: faux.stream,
        streamSimple: (model, context, streamOptions) => {
          const text = JSON.stringify(context.messages);
          const title =
            options.titleFromRequest && text.includes('currentTitle')
              ? /\\"role\\":\\"user\\",\\"text\\":\\"(.*?)(?:\\"|\\\\)/
                  .exec(text)?.[1]
                  ?.slice(0, 60)
                  .trim()
              : null;
          if (title) {
            titles.setResponses([fauxAssistantMessage(title)]);
            return titles.streamSimple(model, context, streamOptions);
          }
          seen.hostRequests.push({ model: model.id, maxTokens: streamOptions?.maxTokens, text });
          return faux.streamSimple(
            model,
            context,
            options.finishHostResponseAfterAbort
              ? { ...streamOptions, signal: undefined }
              : streamOptions,
          );
        },
      },
    }),
  );

  // Anthropic as pi-ai has it: an API key, and a browser subscription sign-in.
  const anthropic = createFauxCore({
    provider: 'anthropic',
    models: [{ id: 'claude-test', name: 'Claude Test' }],
  });
  models.setProvider(
    createProvider({
      id: 'anthropic',
      name: 'Anthropic',
      auth: {
        apiKey: envApiKeyAuth('Anthropic API key', ['ANTHROPIC_API_KEY']),
        oauth: {
          name: 'Anthropic (Claude Pro/Max)',
          isSubscription: true,
          async login(interaction) {
            interaction.notify({
              type: 'auth_url',
              url: 'https://auth.example.test/anthropic/authorize?state=s1',
            });
            const redirect = await interaction.prompt({
              type: 'manual_code',
              message: 'Paste the redirect URL',
              signal: interaction.signal,
            });
            if (!redirect.includes('code=ok')) throw new Error('OAuth state mismatch');
            return {
              type: 'oauth',
              access: 'anthropic-access-secret',
              refresh: 'anthropic-refresh-secret',
              expires: Date.now() + 3_600_000,
            };
          },
          async refresh(credential) {
            return credential;
          },
          async toAuth(credential) {
            return { apiKey: credential.access };
          },
        },
      },
      models: anthropic.models,
      api: { stream: anthropic.stream, streamSimple: anthropic.streamSimple },
    }),
  );

  type TextBarrier = (index: number) => Promise<void> | undefined;
  const barriers: TextBarrier[] = [];
  const workerStream: typeof faux.streamSimple = (...args) => {
    const source = faux.streamSimple(...args);
    const barrier = barriers.shift();
    if (!barrier) return source;
    const gated = createAssistantMessageEventStream();
    void (async () => {
      let index = 0;
      for await (const event of source) {
        if (event.type === 'text_delta') await barrier(index++);
        gated.push(event);
      }
      gated.end(await source.result());
    })();
    return gated;
  };
  const live: LiveModels = {
    models,
    credentials,
    configDir,
    fetch: options.fetch ?? localOnlyFetch,
    decisionFetch: localOnlyFetch,
    // What a subscription sign-in may call, like pi-ai's ChatGPT (Codex) catalog.
    subscriptionModels: (providerId) =>
      providerId === 'openai' ? new Set(['gpt-test-a', 'gpt-test-b']) : null,
    getDeviceId: () => '00000000-0000-4000-8000-000000000001',
    agents: (registry, harnesses) =>
      new PiAgentAdapter({
        harness: (input) => harnesses.runtimeResources(input),
        hookInvoked: (input, hash, entry, event) =>
          harnesses.hookInvoked(input, hash, entry, event),
        mcpDispatched: (input, id, tool) => harnesses.mcp?.dispatched(input, id, tool),
        spawnSdk: () => {
          const { host, worker } = memoryChannelPair();
          mkdirSync(configDir, { recursive: true });
          const directory = mkdtempSync(join(configDir, 'sdk-fixture-'));
          // Test-only SDK sessions use the same deterministic model and never provider HTTP.
          void import('@corral/adapter-pi/sdk-worker')
            .then(({ runSdkWorker }) =>
              runSdkWorker(worker, {
                directory,
                now: () => Date.now(),
                streamFn: (model, context, streamOptions) => {
                  seen.tokens.push(streamOptions?.apiKey);
                  return workerStream(model, context, streamOptions);
                },
                resolveModel: (provider, id) => models.getModel(provider, id),
              }),
            )
            .catch(() => worker.kill());
          return host;
        },
        spawn: () => {
          const { host, worker } = memoryChannelPair();
          // Like the real worker: an endpoint is built from its start frame alone.
          const workerModels = createModels();
          runWorker(worker, {
            streamFn: (model, context, streamOptions) => {
              if (model.provider !== 'openai') {
                return workerModels.streamSimple(model, context, streamOptions);
              }
              seen.tokens.push(streamOptions?.apiKey);
              return workerStream(model, context, streamOptions);
            },
            resolveModel: (provider, id, endpoint) => {
              if (!endpoint) return models.getModel(provider, id);
              workerModels.setProvider(endpointProvider(provider, endpoint));
              return workerModels.getModel(provider, id);
            },
          });
          return host;
        },
        credentials: (model) => registry.credentials(model),
        endpoint: (model) => registry.endpointOf(model),
      }),
  };

  const answerWith = (
    text: string,
    options: {
      checkId?: string;
      lspQuery?: LspQuery;
      mcpCall?: { name: string; args: JsonObject };
    } = {},
  ) => {
    faux.setResponses([
      ...(options.mcpCall
        ? [
            fauxAssistantMessage([fauxToolCall(options.mcpCall.name, options.mcpCall.args)], {
              stopReason: 'toolUse',
            }),
          ]
        : []),
      ...(options.lspQuery
        ? [
            fauxAssistantMessage([fauxToolCall('lsp_query', options.lspQuery)], {
              stopReason: 'toolUse',
            }),
          ]
        : []),
      ...(options.checkId
        ? [
            fauxAssistantMessage([fauxToolCall('run_check', { commandId: options.checkId })], {
              stopReason: 'toolUse',
            }),
          ]
        : []),
      fauxAssistantMessage(text),
    ]);
  };

  /** Scripts one plain text answer (for a host request such as a draft). */
  const replyText = (text: string) => faux.setResponses([fauxAssistantMessage(text)]);

  return {
    live,
    addDecisionModels() {
      models.setProvider(typesafeProvider());
      const original = models.getProvider('openai');
      const decisions = openaiProvider();
      if (!original || !decisions.getAllModels || !decisions.classify || !decisions.filterAllModels)
        throw new Error('OpenAI classifier fixture unavailable');
      const classifiers = decisions.getAllModels().filter((m) => m.type === 'classifier');
      models.setProvider({
        ...original,
        getAllModels: () => [...original.getModels(), ...classifiers],
        classify: decisions.classify,
        filterAllModels: decisions.filterAllModels,
      });
    },
    credentials,
    configDir,
    seen,
    answerWith,
    holdNextWorkerText: (barrier: TextBarrier) => barriers.push(barrier),
    replyText,
    setResponses: (steps: Parameters<typeof faux.setResponses>[0]) => faux.setResponses(steps),
  };
}

/** Requests to this computer only; tests and the E2E harness never reach the network. */
const localOnlyFetch: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new TypeError('fetch failed: offline test server');
  return fetch(input, init);
};

export { type FauxResponseStep, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
