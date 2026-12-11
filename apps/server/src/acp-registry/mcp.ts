import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AcpConversationOptions,
  type AcpMcpTool,
  acpPermissionPolicy,
} from '@corral/adapter-acp';
import {
  createCorralMcpTransport,
  observeMcpDispatch,
  parametersOf,
  TOOL_TEXT,
} from '@corral/adapter-pi';
import type { AgentHost, AgentStartInput, DecisionCancellation } from '@corral/contracts';
import { createMcpToolName, McpClient } from '@earendil-works/pi-mcp';
import { z } from 'zod';
import type { McpService } from '../harness/mcp-service.ts';

const toolList = z
  .array(
    z.object({
      name: z.string().min(1).max(2000),
      description: z.string().optional(),
      inputSchema: z.record(z.string(), z.unknown()),
    }),
  )
  .max(128);

async function listTools(client: McpClient, timeoutMs: number) {
  if (!client.serverCapabilities?.tools) return [];
  const tools = toolList.parse(await client.listTools({ signal: AbortSignal.timeout(timeoutMs) }));
  if (new Set(tools.map(({ name }) => name)).size !== tools.length)
    throw new Error('MCP returned an invalid tool list');
  return tools;
}

function result(text: string, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) };
}

function builtinTools(input: AgentStartInput, host: AgentHost): AcpMcpTool[] {
  if (input.assignment.kind === 'advisor' || input.meeting) return [];
  const names: (
    | 'report_claims'
    | 'spawn_subagents'
    | 'await_tasks'
    | 'ask'
    | 'reply'
    | 'read_artifact'
  )[] = ['report_claims'];
  const allowed = input.role.allowedCollaborationTools;
  if (input.capabilities.delegateTo.length && allowed.includes('spawn_subagents'))
    names.push('spawn_subagents');
  if (input.capabilities.delegateTo.length && allowed.includes('await_tasks'))
    names.push('await_tasks');
  if (input.capabilities.askTo.length && allowed.includes('ask')) names.push('ask');
  if (
    (input.assignment.kind === 'question' || input.capabilities.replyToChildren) &&
    allowed.includes('reply')
  )
    names.push('reply');
  if (allowed.includes('read_artifact')) names.push('read_artifact');
  return names.map((name) => ({
    name,
    description: TOOL_TEXT[name],
    inputSchema: {
      ...parametersOf(name, { ...input.capabilities, assignment: input.assignment }, 'provider'),
    },
    async call(args, signal) {
      signal.throwIfAborted();
      const authorization = await host.authorizeTool({ name, args });
      signal.throwIfAborted();
      const outcome = authorization.ok
        ? await host.executeTool(authorization.toolCallId)
        : authorization;
      return outcome.ok
        ? result(JSON.stringify(outcome.result))
        : result(outcome.error.message, true);
    },
  }));
}

function decisionCancellation(signal: AbortSignal): DecisionCancellation {
  return {
    get aborted() {
      return signal.aborted;
    },
    onCancel(listener) {
      if (signal.aborted) listener();
      else signal.addEventListener('abort', listener, { once: true });
      return () => signal.removeEventListener('abort', listener);
    },
  };
}

export function makeAcpMcpTools(
  mcp: McpService,
  leaseDirectory: string,
): NonNullable<AcpConversationOptions['mcp']> {
  return async (input, host) => {
    const tools = builtinTools(input, host);
    const selection = input.externalMcpSelection;
    const refs = input.role.mcpTools ?? [];
    if (!selection || !refs.length) return { tools };
    if (!host.answerExternalPermission || !host.reportExternalTool)
      throw new Error('ACP MCP requires a host permission and evidence broker');

    const owner = {
      runId: input.runId,
      executionId: input.executionId,
      attemptNo: input.attemptNo,
    };
    const scoped = {
      ...owner,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      harness: {
        policy: 'trusted-native' as const,
        projectTools: selection,
        allowedTools: refs.map(({ name }) => name),
      },
    };
    const resources = await mcp.resources(input.runId, scoped.harness, input.workspaceRef, {
      ...owner,
      effectId: `mcp_${randomUUID()}`,
    });
    const directory = await mkdtemp(join(tmpdir(), 'corral-acp-mcp-'));
    const clients: McpClient[] = [];
    const close = async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
      await rm(directory, { recursive: true, force: true });
    };
    const permission = host.answerExternalPermission.bind(host);
    const report = host.reportExternalTool.bind(host);
    try {
      for (const { server } of resources.mcp ?? []) {
        const selected = new Set(
          refs.filter((ref) => ref.serverId === server.id).map(({ name }) => name),
        );
        if (!selected.size) continue;
        const client = new McpClient({
          name: 'Corral ACP',
          version: '1',
          connectTimeoutMs: server.timeoutMs,
        });
        clients.push(client);
        const transport = createCorralMcpTransport(
          server,
          resources.cwd,
          directory,
          (id, challenge) => mcp.authorization(scoped, id, challenge),
          leaseDirectory,
        );
        const providerNames = new Map<string, string>();
        observeMcpDispatch(transport, server, (id, tool) =>
          mcp.dispatched(scoped, id, tool, tool ? providerNames.get(tool) : undefined),
        );
        await client.connect(transport);
        const offered = await listTools(client, server.timeoutMs);
        const baseNames = offered.map(({ name }) =>
          `mcp__${server.id}__${name}`.replace(/[^A-Za-z0-9_]/g, '_'),
        );
        for (const tool of offered) {
          const name = createMcpToolName(
            server.id,
            tool.name,
            (base) => baseNames.indexOf(base) !== baseNames.lastIndexOf(base),
          );
          if (!selected.has(name)) continue;
          providerNames.set(tool.name, name);
          tools.push({
            name,
            ...(tool.description ? { description: tool.description.slice(0, 1000) } : {}),
            inputSchema: tool.inputSchema,
            async call(args, signal) {
              signal.throwIfAborted();
              await mcp.checkTool(scoped, name, args);
              signal.throwIfAborted();
              const toolCallId = `corral_mcp_${randomUUID()}`;
              const options = [
                { optionId: 'allow', kind: 'allow_once' as const },
                { optionId: 'reject', kind: 'reject_once' as const },
              ];
              const answer = await permission(
                { toolCallId, kind: 'other', paths: [], options, rawInput: { tool: name } },
                acpPermissionPolicy(resources.cwd ?? '', { kind: 'other' }),
                decisionCancellation(signal),
              );
              if (answer.outcome === 'rejected' || answer.outcome === 'cancelled')
                return result('MCP tool permission was not granted', true);
              await mcp.checkTool(scoped, name, args);
              signal.throwIfAborted();
              await report({ toolCallId, kind: 'other', phase: 'started' });
              let output: Awaited<ReturnType<McpClient['callTool']>>;
              try {
                signal.throwIfAborted();
                output = await client.callTool(tool.name, args, {
                  signal,
                  timeoutMs: server.timeoutMs,
                });
              } catch (error) {
                await report({ toolCallId, kind: 'other', phase: 'finished', outcome: 'failed' });
                throw error;
              }
              await report({
                toolCallId,
                kind: 'other',
                phase: 'finished',
                outcome: output.isError ? 'failed' : 'succeeded',
              });
              return { ...output };
            },
          });
          selected.delete(name);
        }
        if (selected.size) throw new Error('A selected MCP tool is unavailable');
      }
      return { tools, close };
    } catch (error) {
      await close();
      throw error;
    }
  };
}
