import { Identifier, RunStatus } from '@corral/contracts';
import { z } from 'zod';
import { CliError } from './input.ts';
import { RUN_LIST_LIMIT, type RunReader } from './observe.ts';

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_WAIT_SECONDS = 50;

const Frame = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type RequestId = string | number;

function tool<T extends z.ZodType>(
  description: string,
  input: T,
  call: (reader: RunReader, input: z.infer<T>, signal: AbortSignal) => Promise<unknown>,
) {
  return {
    description,
    inputSchema: z.toJSONSchema(input, { io: 'input' }),
    call: (reader: RunReader, args: unknown, signal: AbortSignal) => {
      const parsed = input.safeParse(args);
      if (!parsed.success)
        throw new CliError(`Invalid arguments: ${z.prettifyError(parsed.error)}`);
      return call(reader, parsed.data, signal);
    },
  };
}

const TOOLS = new Map(
  Object.entries({
    list_runs: tool(
      'List Corral runs in this workspace, newest first. needsPerson means a person must answer in Corral Studio before the run continues.',
      z.strictObject({
        sessionId: Identifier.optional(),
        status: RunStatus.optional(),
        limit: z.int().min(1).max(RUN_LIST_LIMIT).optional(),
      }),
      (reader, input) => reader.list(input),
    ),
    run_status: tool(
      `Read one Corral run: its status and the verdict of each check it ran. With waitSeconds (up to ${MAX_WAIT_SECONDS}), return as soon as the run ends or needs a person; if it is still going, call again.`,
      z.strictObject({
        runId: Identifier,
        waitSeconds: z.int().min(0).max(MAX_WAIT_SECONDS).optional(),
      }),
      (reader, { runId, waitSeconds }, signal) =>
        reader.status(runId, waitSeconds ? { ms: waitSeconds * 1000, signal } : undefined),
    ),
    run_brief: tool(
      "Read a Corral run's public Proof Brief: criteria, review verdict, and checks compared between the base and the result, each with its provenance.",
      z.strictObject({ runId: Identifier }),
      (reader, { runId }) => reader.brief(runId),
    ),
  }),
);

export async function serveMcp(
  lines: AsyncIterable<string>,
  write: (line: string) => void,
  reader: RunReader,
) {
  const pending = new Map<RequestId, AbortController>();
  const calls = new Set<Promise<void>>();
  const send = (id: RequestId | null, body: Record<string, unknown>) =>
    write(JSON.stringify({ jsonrpc: '2.0', id, ...body }));
  const refuse = (id: RequestId | null, code: number, message: string) =>
    send(id, { error: { code, message } });
  const say = (text: string, isError?: true) => ({
    result: { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) },
  });

  const call = async (id: RequestId, params: Record<string, unknown>) => {
    const chosen = TOOLS.get(String(params.name));
    if (!chosen) return refuse(id, -32602, 'Unknown tool');
    if (pending.has(id)) return refuse(id, -32600, 'Request ID is in use');
    const cancel = new AbortController();
    pending.set(id, cancel);
    let answer: Record<string, unknown>;
    try {
      answer = say(
        JSON.stringify(await chosen.call(reader, params.arguments ?? {}, cancel.signal)),
      );
    } catch (error) {
      answer = say(
        error instanceof CliError ? error.message : 'Corral could not read this workspace.',
        true,
      );
    } finally {
      pending.delete(id);
    }
    if (!cancel.signal.aborted) send(id, answer);
  };

  for await (const line of lines) {
    if (!line.trim()) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      refuse(null, -32700, 'Parse error');
      continue;
    }
    const frame = Frame.safeParse(raw);
    if (!frame.success) {
      refuse(null, -32600, 'Invalid request');
      continue;
    }
    const { id, method, params = {} } = frame.data;
    if (id === undefined) {
      if (method === 'notifications/cancelled') pending.get(params.requestId as RequestId)?.abort();
      continue;
    }
    if (method === 'initialize')
      send(id, {
        result: {
          protocolVersion:
            MCP_VERSIONS.find((version) => version === params.protocolVersion) ?? MCP_VERSIONS[0],
          serverInfo: { name: 'corral', version: '1' },
          capabilities: { tools: {} },
        },
      });
    else if (method === 'ping') send(id, { result: {} });
    else if (method === 'tools/list')
      send(id, {
        result: {
          tools: [...TOOLS].map(([name, { description, inputSchema }]) => ({
            name,
            description,
            inputSchema,
            annotations: { readOnlyHint: true },
          })),
        },
      });
    else if (method === 'tools/call') {
      const running = call(id, params).finally(() => calls.delete(running));
      calls.add(running);
    } else refuse(id, -32601, 'Method not found');
  }
  for (const cancel of pending.values()) cancel.abort();
  await Promise.all(calls);
}
