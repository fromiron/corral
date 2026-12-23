import { Identifier, RunStatus } from '@corral/contracts';
import { z } from 'zod';
import { CliError } from './input.ts';
import { RUN_LIST_LIMIT, type RunReader } from './observe.ts';
import type { WorkDesk } from './outside-work.ts';

const MCP_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_WAIT_SECONDS = 50;

const Frame = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type RequestId = string | number;
interface Caller {
  reader: RunReader;
  work: WorkDesk;
  client: string;
  signal: AbortSignal;
}
const WaitSeconds = z.int().min(0).max(MAX_WAIT_SECONDS).optional();
const Client = z
  .object({ title: z.string().optional(), name: z.string().optional() })
  .transform(({ title, name }) =>
    (title || name || '')
      .replace(/\p{Cc}/gu, '')
      .trim()
      .slice(0, 60),
  )
  .catch('');

function tool<T extends z.ZodType>(
  description: string,
  input: T,
  call: (caller: Caller, input: z.infer<T>) => Promise<unknown>,
  readOnlyHint = true,
) {
  return {
    description,
    annotations: { readOnlyHint },
    inputSchema: z.toJSONSchema(input, { io: 'input' }),
    call: (caller: Caller, args: unknown) => {
      const parsed = input.safeParse(args);
      if (!parsed.success)
        throw new CliError(`Invalid arguments: ${z.prettifyError(parsed.error)}`);
      return call(caller, parsed.data);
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
      ({ reader }, input) => reader.list(input),
    ),
    run_status: tool(
      `Read one Corral run: its status and the verdict of each check it ran. With waitSeconds (up to ${MAX_WAIT_SECONDS}), return as soon as the run ends or needs a person; if it is still going, call again.`,
      z.strictObject({
        runId: Identifier,
        waitSeconds: WaitSeconds,
      }),
      ({ reader, signal }, { runId, waitSeconds }) =>
        reader.status(runId, waitSeconds ? { ms: waitSeconds * 1000, signal } : undefined),
    ),
    run_brief: tool(
      "Read a Corral run's public Proof Brief: criteria, review verdict, and checks compared between the base and the result, each with its provenance.",
      z.strictObject({ runId: Identifier }),
      ({ reader }, { runId }) => reader.brief(runId),
    ),
    start_work: tool(
      "Hand a coding task to Corral. It runs in Corral Studio, which must be open, with the project's model and permissions. Without sessionId it opens a new conversation in its own Git worktree, made from the last commit of the project folder: uncommitted changes are not included, and its own changes stay uncommitted there, so ask for a commit if you want them on the returned branch. With sessionId it queues a follow-up in that conversation. projectId defaults to the project of the folder this server runs in. Returns a workId; follow it with work_status. Never send the same task twice.",
      z.strictObject({
        request: z.string().trim().min(1).max(20_000),
        projectId: Identifier.optional(),
        sessionId: Identifier.optional(),
      }),
      ({ work, client }, { request, ...target }) => work.start(client, request, target),
      false,
    ),
    work_status: tool(
      `Read work you started with start_work: its status, checks, branch and, once done, the answer. done means the whole request ended, reviews and repairs included. needsPerson means a person must answer in Corral Studio. With waitSeconds (up to ${MAX_WAIT_SECONDS}), return as soon as either happens; if it is still going, call again.`,
      z.strictObject({ workId: Identifier, waitSeconds: WaitSeconds }),
      ({ work, signal }, { workId, waitSeconds }) =>
        work.status(workId, waitSeconds ? { ms: waitSeconds * 1000, signal } : undefined),
    ),
    stop_work: tool(
      'Stop work you started with start_work. Work that already ended stays as it is.',
      z.strictObject({ workId: Identifier }),
      ({ work }, { workId }) => work.stop(workId),
      false,
    ),
    run_checks: tool(
      `Run the checks registered for the project once in a conversation's working copy and return their verdicts, not their output. Waits up to waitSeconds (default and maximum ${MAX_WAIT_SECONDS}). If done is false, call again with the returned checkRunId to keep waiting without starting them again.`,
      z.strictObject({
        sessionId: Identifier,
        checkRunId: Identifier.optional(),
        waitSeconds: WaitSeconds,
      }),
      ({ work, signal }, { sessionId, checkRunId, waitSeconds = MAX_WAIT_SECONDS }) =>
        work.check(sessionId, checkRunId, { ms: waitSeconds * 1000, signal }),
      false,
    ),
  }),
);

export async function serveMcp(
  lines: AsyncIterable<string>,
  write: (line: string) => void,
  reader: RunReader,
  work: WorkDesk,
) {
  let client = 'MCP';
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
        JSON.stringify(
          await chosen.call(
            { reader, work, client, signal: cancel.signal },
            params.arguments ?? {},
          ),
        ),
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
    if (method === 'initialize') {
      client = Client.parse(params.clientInfo) || client;
      send(id, {
        result: {
          protocolVersion:
            MCP_VERSIONS.find((version) => version === params.protocolVersion) ?? MCP_VERSIONS[0],
          serverInfo: { name: 'corral', version: '1' },
          capabilities: { tools: {} },
        },
      });
    } else if (method === 'ping') send(id, { result: {} });
    else if (method === 'tools/list')
      send(id, {
        result: {
          tools: [...TOOLS].map(([name, { description, inputSchema, annotations }]) => ({
            name,
            description,
            inputSchema,
            annotations,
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
