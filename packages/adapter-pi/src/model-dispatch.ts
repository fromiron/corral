import type { AssistantMessageEvent, Model } from '@earendil-works/pi-ai';
import { providerRequestFence } from './request-fence.ts';

type UnsentReason = 'adapter_refused' | 'target_cancelled';
export function modelDispatch(
  model: Model<string>,
  signal: AbortSignal | undefined,
  reportStart: () => void | Promise<void>,
  reportUnsent: (reason: UnsentReason) => void | Promise<void>,
) {
  let outcome: Promise<void> | undefined;
  let refused = false;
  let checking = false;
  const started = () => (outcome ??= Promise.resolve(reportStart()));
  const unsent = (reason: UnsentReason) => {
    if (!outcome) {
      refused = true;
      outcome = Promise.resolve(reportUnsent(reason));
    }
    return outcome;
  };
  const fence = providerRequestFence(model, undefined, signal, started);
  const reason = () => (signal?.aborted ? 'target_cancelled' : 'adapter_refused');
  const failure = async () => {
    if (checking || fence) await unsent(reason());
    else await outcome;
  };
  return {
    options: {
      ...(fence ? { fetch: fence.fetch, transport: 'sse' as const } : {}),
    },
    started,
    unsent,
    failure,
    fence,
    async validate<T>(check: () => Promise<T>, onResponse?: (status: number) => Promise<void>) {
      checking = true;
      try {
        const actual = await check();
        if (refused || signal?.aborted) throw new Error('model request refused before transport');
        fence?.approve(actual, onResponse);
        checking = false;
        return actual;
      } catch (error) {
        await unsent(reason());
        throw error;
      }
    },
    async event(event: AssistantMessageEvent) {
      if (event.type === 'error') await failure();
      else if (
        event.type === 'done' ||
        event.type === 'toolcall_end' ||
        ('delta' in event && event.delta.length > 0)
      )
        await started();
    },
  };
}
