import {
  modelBridgeChannel,
  PiAgentAdapter,
  processChannel,
  SDK_WORKER_ENTRY,
  sandboxChannel,
  sdkProcessChannel,
  WORKER_ENTRY,
} from '@corral/adapter-pi';
import { builtinModels, getBuiltinModels } from '@earendil-works/pi-ai/providers/all';
import type { LiveModels } from './app.ts';
import {
  CODEX_PROVIDER,
  codexAuthPath,
  defaultProfilesFor,
  FileCredentialStore,
  installationId,
  LayeredCredentialStore,
  readCodexLogin,
  userConfigDir,
} from './models/index.ts';

// Live runs: sign-in is stored in the user's config directory, outside the
// workspace; each execution runs in its own worker process and gets a token per request.
export function createLiveModels(): LiveModels {
  const configDir = userConfigDir();
  const own = new FileCredentialStore(configDir);
  // Corral's own sign-in first; otherwise the Codex CLI login, read only.
  const codexPath = codexAuthPath();
  const credentials = new LayeredCredentialStore(own, codexPath);
  return {
    models: builtinModels({ credentials }),
    credentials,
    configDir,
    getDeviceId: () => installationId(configDir),
    // A ChatGPT sign-in reaches only the models of pi-ai's ChatGPT-account (Codex) catalog.
    subscriptionModels: (providerId) =>
      providerId === 'openai' || providerId === CODEX_PROVIDER
        ? new Set(getBuiltinModels(CODEX_PROVIDER).map((m) => m.id))
        : null,
    defaultProfiles: async () =>
      defaultProfilesFor({
        ownOpenAI: (await own.read('openai').catch(() => undefined)) !== undefined,
        codexLogin: readCodexLogin(codexPath).state === 'found',
      }),
    agents: (registry, harnesses, workerLeaseDirectory) =>
      new PiAgentAdapter({
        spawn: (input) =>
          modelBridgeChannel(
            input.model.workerIsolation
              ? sandboxChannel(WORKER_ENTRY, { leaseDirectory: workerLeaseDirectory })
              : processChannel(WORKER_ENTRY, {
                  leaseDirectory: workerLeaseDirectory,
                  env: { CORRAL_MODEL_BRIDGE: '1' },
                }),
            registry.modelBroker(input.model, input),
          ),
        spawnSdk: (input, resources) =>
          modelBridgeChannel(
            input.model.workerIsolation
              ? sandboxChannel(SDK_WORKER_ENTRY, {
                  leaseDirectory: workerLeaseDirectory,
                  contentRoots: resources.bundles.map((bundle) => bundle.root),
                })
              : sdkProcessChannel(SDK_WORKER_ENTRY, {
                  leaseDirectory: workerLeaseDirectory,
                  env: { CORRAL_MODEL_BRIDGE: '1' },
                }),
            registry.modelBroker(input.model, input),
          ),
        harness: (input) => harnesses.runtimeResources(input),
        hookInvoked: (input, hash, entry, event) =>
          harnesses.hookInvoked(input, hash, entry, event),
        mcpDispatched: (input, id, tool) => harnesses.mcp?.dispatched(input, id, tool),
        cancelGraceMs: 9_000,
        credentials: (model) => registry.credentials(model),
        endpoint: (model) => registry.endpointOf(model),
      }),
  };
}
