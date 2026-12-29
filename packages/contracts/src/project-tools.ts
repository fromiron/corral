import { z } from 'zod';
import { RegisteredPreviewService } from './command-execution.ts';
import { RegisteredDeployment } from './deployment.ts';
import { ContentHash } from './harness.ts';
import { Identifier } from './ids.ts';
import { VisualScenarioConfig } from './proof-brief.ts';

import { SecretEnvName } from './secret-requests.ts';

export const PROJECT_TOOL_LIMITS = { nameLength: 80, argumentLength: 500, parts: 30 } as const;
export const WORKSPACE_CHECKS_MAX = 10;

const argument = z.string().min(1).max(PROJECT_TOOL_LIMITS.argumentLength);
const commandParts = (part: z.ZodString) => z.array(part).min(1).max(PROJECT_TOOL_LIMITS.parts);
const Launch = {
  id: Identifier,
  name: z.string().trim().min(1).max(PROJECT_TOOL_LIMITS.nameLength),
  argv: commandParts(argument.refine((value) => !value.includes('\0'), 'NUL in argument')),
  timeoutMs: z
    .int()
    .min(1000)
    .max(30 * 60_000),
};
export const RegisteredCheck = z.strictObject({
  ...Launch,
  preparation: z.literal('pnpm_frozen').optional(),
});
export type RegisteredCheck = z.infer<typeof RegisteredCheck>;
export const CheckRegistrationCandidate = z.strictObject({
  name: z
    .string()
    .regex(/^[^=\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
    .trim()
    .min(1)
    .max(PROJECT_TOOL_LIMITS.nameLength),
  argv: commandParts(argument.regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)),
});
export type CheckRegistrationCandidate = z.infer<typeof CheckRegistrationCandidate>;

export const ProjectCheckCandidates = z.strictObject({
  bindingId: Identifier,
  checksRevision: z.int().nonnegative(),
  packageManager: z.enum(['npm', 'pnpm', 'yarn', 'bun']).nullable(),
  candidates: z.array(CheckRegistrationCandidate).max(WORKSPACE_CHECKS_MAX),
  reason: z.enum(['manifest_unavailable', 'manager_ambiguous']).optional(),
});
export type ProjectCheckCandidates = z.infer<typeof ProjectCheckCandidates>;

const WorkspaceSetup = z.strictObject({
  setupCommand: z
    .string()
    .min(1)
    .max(32000)
    .refine((value) => !value.includes('\0'), 'NUL in the setup command')
    .nullable()
    .optional(),
  setupRevision: z.int().nonnegative().optional(),
  expectedHash: ContentHash.optional(),
});
export const WorkspaceConfiguration = z.union([
  WorkspaceSetup.extend({
    verifyCommands: z.array(RegisteredCheck).max(WORKSPACE_CHECKS_MAX),
    expectedChecksRevision: z.int().nonnegative(),
    expectedBindingId: Identifier,
  }),
  WorkspaceSetup.extend({
    verifyCommands: z.never().optional(),
    expectedChecksRevision: z.never().optional(),
    expectedBindingId: Identifier.optional(),
  }),
]);
export type WorkspaceConfiguration = z.infer<typeof WorkspaceConfiguration>;

export const RegisteredLspServer = z.strictObject({
  ...Launch,
  languageIds: z
    .array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_+-]{0,59}$/))
    .min(1)
    .max(20),
  fileExtensions: z
    .array(z.string().regex(/^\.[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,39}$/))
    .min(1)
    .max(40),
});
export type RegisteredLspServer = z.infer<typeof RegisteredLspServer>;
export const MCP_SEARCH_SOURCE = 'extension:pi-tool-search@1.3.0';
export function deferredMcpNames(
  names: readonly string[],
  servers: readonly string[],
  onDemand = false,
) {
  const selected = names.filter((name) => servers.some((id) => name.startsWith(`mcp__${id}__`)));
  return new Set(onDemand || selected.length >= 16 ? selected : []);
}

const McpCommon = {
  id: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .refine((value) => !value.includes('__'), 'MCP namespace separator is reserved'),
  name: Launch.name,
  timeoutMs: Launch.timeoutMs.max(300000),
  exposure: z.enum(['direct', 'codemode']),
  enabled: z.boolean().optional(),
  sourcePackageHash: ContentHash.optional(),
};
export const McpAuth = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('bearer'), credentialRef: Identifier }),
  z.strictObject({
    kind: z.literal('oauth'),
    credentialRef: Identifier,
    scope: z.string().trim().min(1).max(2000),
    clientId: z.string().min(1).max(500).optional(),
  }),
]);
export const McpUrl = z
  .url()
  .max(2000)
  .refine((value) => {
    return (
      !/[\s\p{Cc}]/u.test(value) &&
      (/^https:\/\/[^/?#@]+(?:[/?][^#]*)?$/i.test(value) ||
        /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?][^#]*)?$/i.test(value))
    );
  }, 'MCP requires HTTPS or loopback HTTP without URL credentials');
export const PLAYWRIGHT_MCP_VERSION = '0.0.88';
export const LocalBrowserRecipe = z.strictObject({
  fixtureOnly: z.literal(true),
  backendVersion: z.enum(['0.0.83', PLAYWRIGHT_MCP_VERSION]),
  origin: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/)
    .refine((value) => {
      const port = Number(value.slice(value.lastIndexOf(':') + 1));
      return port >= 1024 && port <= 65535;
    }, 'one loopback fixture origin on port 1024-65535 is required'),
  executablePath: z
    .string()
    .min(1)
    .max(4096)
    .refine(
      (value) => (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) && !value.includes('\0'),
      'an installed browser executable is required',
    ),
  readyText: z.string().trim().min(1).max(200),
});
export type LocalBrowserRecipe = z.infer<typeof LocalBrowserRecipe>;
export const RegisteredMcpServer = z.discriminatedUnion('transport', [
  z.strictObject({
    ...McpCommon,
    transport: z.literal('stdio'),
    argv: Launch.argv,
    browser: LocalBrowserRecipe.optional(),
  }),
  z.strictObject({ ...McpCommon, transport: z.literal('http'), url: McpUrl, auth: McpAuth }),
]);
export type RegisteredMcpServer = z.infer<typeof RegisteredMcpServer>;
/** Private IPC only; never included in run events or exports. */
export const McpChallenge = z.strictObject({
  status: z.union([z.literal(401), z.literal(403)]),
  wwwAuthenticate: z.string().max(4000).optional(),
  rejectedToken: z.string().max(16000).optional(),
});
export type McpChallenge = z.infer<typeof McpChallenge>;
export const ProjectToolConfig = z
  .strictObject({
    allowedSecretEnvVars: z.array(SecretEnvName).optional(),
    checks: z.array(RegisteredCheck).max(64),
    lspServers: z.array(RegisteredLspServer).max(16),
    mcpServers: z.array(RegisteredMcpServer).max(16).optional(),
    visualScenarios: z.array(VisualScenarioConfig).max(16).optional(),
    previewServices: z.array(RegisteredPreviewService).max(16).optional(),
    deployments: z.array(RegisteredDeployment).max(16).optional(),
  })
  .refine(
    (config) =>
      new Set(config.visualScenarios?.map((s) => s.scenarioId)).size ===
        (config.visualScenarios?.length ?? 0) &&
      (config.visualScenarios ?? []).every((s) =>
        config.previewServices?.some((p) => p.id === s.serviceCommandId),
      ) &&
      [
        config.checks,
        config.lspServers,
        config.mcpServers ?? [],
        config.deployments ?? [],
        config.previewServices ?? [],
      ].every((items) => new Set(items.map((item) => item.id)).size === items.length),
    'duplicate tool ID',
  );
export type ProjectToolConfig = z.infer<typeof ProjectToolConfig>;
export const ProjectToolConfigRevision = ProjectToolConfig.safeExtend({
  projectId: Identifier,
  revision: z.int().min(1),
  hash: ContentHash,
  createdAt: z.iso.datetime(),
});
export type ProjectToolConfigRevision = z.infer<typeof ProjectToolConfigRevision>;
export const ProjectToolTrustTarget = z.strictObject({
  projectId: Identifier,
  kind: z.enum(['check', 'lsp', 'mcp']),
  id: Identifier,
  fingerprint: ContentHash,
});
export type ProjectToolTrustTarget = z.infer<typeof ProjectToolTrustTarget>;
