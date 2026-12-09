import { zstdDecompressSync } from 'node:zlib';
import { canonicalJson } from '@corral/contracts';
import type { Model } from '@earendil-works/pi-ai';

/** The provider may rebuild/retry internally; the permit still authorizes only one HTTP send. */
export function providerRequestFence(
  model: Pick<Model<string>, 'api' | 'baseUrl' | 'id'>,
  fetcher = globalThis.fetch,
  signal?: AbortSignal,
  onStart?: () => void | Promise<void>,
) {
  if (
    ![
      'openai-responses',
      'openai-codex-responses',
      'openai-completions',
      'anthropic-messages',
    ].includes(model.api)
  )
    return undefined;
  const base = model.baseUrl.replace(/\/+$/, '');
  const destination = new URL(
    model.api === 'anthropic-messages'
      ? `${base}/v1/messages?beta=true`
      : model.api === 'openai-codex-responses'
        ? base.endsWith('/codex/responses')
          ? base
          : `${base}${base.endsWith('/codex') ? '' : '/codex'}/responses`
        : `${base}/${model.api === 'openai-responses' ? 'responses' : 'chat/completions'}`,
  ).href;
  let approved: string | undefined;
  let transportHeaders: Record<string, string | null> | undefined;
  let sent = false;
  let afterSend: ((status: number) => Promise<void>) | undefined;
  return {
    approve(payload: unknown, onSent?: (status: number) => Promise<void>) {
      if (approved !== undefined || sent) throw new Error('provider permit already used');
      afterSend = onSent;
      if (
        !payload ||
        typeof payload !== 'object' ||
        (payload as { model?: unknown }).model !== model.id
      )
        throw new Error('provider payload model differs from the permit');
      // Pi's parameter objects contain undefined fields that its JSON transport omits.
      const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
      if (model.api === 'anthropic-messages') {
        transportHeaders = {};
        // Anthropic's SDK moves these fields from the parameter object into HTTP headers.
        for (const [field, header] of Object.entries({
          betas: 'anthropic-beta',
          user_profile_id: 'anthropic-user-profile-id',
          workspace_id: 'anthropic-workspace-id',
        })) {
          const value = body[field];
          if (
            value !== undefined &&
            (field === 'betas'
              ? !Array.isArray(value) || value.some((item) => typeof item !== 'string')
              : typeof value !== 'string')
          )
            throw new Error('invalid provider transport metadata');
          transportHeaders[header] = value === undefined ? null : String(value);
          delete body[field];
        }
      }
      approved = canonicalJson(body);
    },
    fetch: (async (input, init) => {
      if (signal?.aborted) throw new Error('provider request cancelled');
      if (sent || approved === undefined) throw new Error('provider request has no unused permit');
      const request = input instanceof Request ? input : undefined;
      const url = new URL(request?.url ?? String(input));
      if (
        url.href !== destination ||
        (init?.method ?? request?.method ?? 'GET').toUpperCase() !== 'POST'
      )
        throw new Error('provider destination differs from the permit');
      const headers = new Headers(init?.headers ?? request?.headers);
      const encoding = (headers.get('content-encoding') ?? 'identity').trim().toLowerCase();
      let serialized: string | undefined;
      try {
        let body: string | null = null;
        if (encoding === 'identity') {
          body =
            typeof init?.body === 'string'
              ? init.body
              : init?.body == null && request
                ? await request.clone().text()
                : null;
        } else if (encoding === 'zstd') {
          // Pi's subscription SSE transport compresses after its payload hook.
          // Compare decoded JSON while forwarding the original wire bytes.
          const bytes =
            init?.body instanceof Uint8Array
              ? init.body
              : init?.body == null && request
                ? new Uint8Array(await request.clone().arrayBuffer())
                : null;
          if (bytes !== null) body = zstdDecompressSync(bytes).toString('utf8');
        }
        if (body !== null) serialized = canonicalJson(JSON.parse(body));
      } catch {
        /* Refuse without including request data in the error. */
      }
      if (serialized !== approved) throw new Error('provider payload differs from the permit');
      if (
        transportHeaders &&
        Object.entries(transportHeaders).some(([name, value]) => headers.get(name) !== value)
      )
        throw new Error('provider transport metadata differs from the permit');
      if (signal?.aborted) throw new Error('provider request cancelled');
      if (sent) throw new Error('provider request has no unused permit');
      sent = true;
      const pending = fetcher(input, {
        ...init,
        ...(signal ? { signal } : {}),
        redirect: 'error',
      });
      const [response] = await Promise.all([pending, onStart?.()]);
      await afterSend?.(response.status);
      return response;
    }) satisfies typeof fetch,
  };
}
