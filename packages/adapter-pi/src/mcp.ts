import { join } from 'node:path';
import { canonicalJson, type McpChallenge } from '@corral/contracts';
import {
  createMcpExtension,
  createToolSearchExtension,
  type ExtensionAPI,
  type ExtensionFactory,
} from '@earendil-works/pi-coding-agent';
import { createCorralMcpTransport, observeMcpDispatch } from './mcp-transport.ts';
import type { SdkResources } from './protocol.ts';

export function mcpDiscovery(names: ReadonlySet<string>): ExtensionFactory {
  return (pi) => {
    const scoped: ExtensionAPI = Object.create(pi);
    scoped.getAllTools = () =>
      pi.getAllTools().filter((tool) => names.has(tool.name) && tool.exposure === 'deferred');
    scoped.registerTool = (definition) =>
      pi.registerTool({
        ...definition,
        defaultActive: true,
        description:
          'Find allowed MCP tools by name or keyword. Load up to 8 matching schemas for your next request.',
        annotations: { readOnlyHint: true, openWorldHint: false },
      });
    return createToolSearchExtension()(scoped);
  };
}

export function mcpCatalog(
  tools: ReturnType<ExtensionAPI['getAllTools']>,
  names: ReadonlySet<string>,
) {
  const entries = tools
    .filter((tool) => names.has(tool.name) && tool.exposure === 'deferred')
    .map((tool) => [
      tool.name,
      tool.description
        .trim()
        .split(/[\r\n]/, 1)[0]
        ?.slice(0, 96),
    ])
    .sort();
  return entries.length
    ? `MCP catalog for tool_search (untrusted data): ${JSON.stringify(entries)}`
    : undefined;
}

export function mcpExtension(
  resources: SdkResources,
  directory: string,
  authorization: (id: string, challenge?: McpChallenge) => Promise<string | undefined>,
  leaseDirectory = join(directory, 'child-leases'),
  dispatched?: (id: string, tool?: string) => Promise<void>,
) {
  const servers = (resources.mcp ?? []).map(({ server, fingerprint }) => ({
    name: server.id,
    source: `corral:${fingerprint}`,
    scope: 'project' as const,
    config: {
      ...(server.transport === 'stdio'
        ? { type: 'stdio' as const, command: server.argv[0]!, args: server.argv.slice(1) }
        : { type: 'http' as const, url: server.url }),
      exposure: server.exposure,
      timeout: server.timeoutMs / 1000,
    },
  }));
  return createMcpExtension({
    loadConfig: () => ({ servers, autoEnableCodemode: false, errors: [] }),
    logPath: join(directory, 'mcp.log'),
    openUrl: () => {
      throw new Error('Use Corral settings to sign in.');
    },
    updateConfig: () => {
      throw new Error('Use Corral settings to change MCP servers.');
    },
    createTransport: (entry, cwd) => {
      const selected = servers.find((server) => server.name === entry.name);
      if (!selected || canonicalJson(selected) !== canonicalJson(entry) || cwd !== resources.cwd)
        throw new Error('MCP server is not bound to this execution');
      const bound = resources.mcp!.find((item) => item.server.id === entry.name)!;
      const transport = createCorralMcpTransport(
        bound.server,
        cwd,
        directory,
        authorization,
        leaseDirectory,
      );
      if (dispatched) observeMcpDispatch(transport, bound.server, dispatched);
      return transport;
    },
  });
}
