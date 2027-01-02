import { fileURLToPath } from 'node:url';

export { type PiAdapterOptions, PiAgentAdapter } from './adapter.ts';
export { type Channel, memoryChannelPair, processChannel, sdkProcessChannel } from './channel.ts';
export { editText, PiEditError } from './edit.ts';
export {
  ENDPOINT_DEFAULTS,
  EndpointSpec,
  endpointModelDefaults,
  endpointProvider,
  KEYLESS_PLACEHOLDER,
  knownEndpointModel,
  requestKeyAuth,
} from './endpoint.ts';
export { downloadPiPackage, inspectPiPackage } from './packages.ts';
export {
  CORE_PROTOCOL_VERSION,
  HostFrame,
  SDK_PROTOCOL_VERSION,
  SdkHostFrame,
  type SdkResources,
  SdkWorkerFrame,
  WorkerFrame,
  WorkerTool,
} from './protocol.ts';
export { corralToolResultContent } from './tool-result-content.ts';
export { normalizeUsage, type UsageObservation } from './usage.ts';
export { runWorker, type WorkerDeps } from './worker.ts';
export { recoverSdkWorkers } from './worker-leases.ts';
export { parametersOf, TOOL_TEXT } from './worker-tools.ts';

/** The live worker's entry file, for `processChannel` (one child process per execution). */
export const WORKER_ENTRY = fileURLToPath(new URL('./worker-main.ts', import.meta.url));
export const SDK_WORKER_ENTRY = fileURLToPath(new URL('./sdk-worker-main.ts', import.meta.url));

export type { PreviewBrowserTarget } from './browser-policy.ts';
export { assertBrowserCall, assertOwnedBrowserOrigin, BROWSER_TOOLS } from './browser-policy.ts';
export { type McpProbeTool, probeMcp } from './mcp-probe.ts';
export {
  createCorralMcpTransport,
  createPreviewBrowserTransport,
  observeMcpDispatch,
  type PreviewBrowserOptions,
} from './mcp-transport.ts';
export { type ModelBroker, modelBridgeChannel } from './model-bridge.ts';
export { ContextMeter, measureContext } from './ported/dsh/context.ts';
export { modelReasoningCapabilities, reasoningRequest, requestOutputCap } from './reasoning.ts';
export { managedRetryStream } from './request-retry.ts';
export { linuxSystemMounts, sandboxChannel } from './sandbox-channel.ts';
export { createSharedPreviewBrowserTransport } from './shared-preview-browser.ts';
export { staticToolDescriptors } from './static-tools.ts';
