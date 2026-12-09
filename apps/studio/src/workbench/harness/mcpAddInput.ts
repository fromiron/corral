import { McpServerDraft, type ProjectMcpRoleChange } from '@corral/contracts';

type Result = { draft: McpServerDraft } | { problem: 'invalid' | 'credentials' };
const refused: Result = { problem: 'credentials' };
const invalid: Result = { problem: 'invalid' };
const common = { enabled: true, timeoutMs: 30_000, exposure: 'direct' } as const;
const privateKey =
  /^(?:authorization|proxy-authorization|headers?|env|credentials?|credentialRef|secrets?|password|tokens?|(?:access|refresh)[_-]?token|(?:x[-_])?api[-_]?key|client[-_]?secret)$/i;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const basename = (value: string) => value.split(/[\\/]/).at(-1) ?? '';

function hasPrivateField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasPrivateField);
  return (
    object(value) &&
    Object.entries(value).some(([key, nested]) => privateKey.test(key) || hasPrivateField(nested))
  );
}

function privateArg(arg: string) {
  if (/^[A-Z_][A-Z0-9_]*=/.test(arg) || /^(?:Bearer\s|Authorization:)/i.test(arg)) return true;
  const flag = arg.replace(/^--?/, '').split('=')[0] ?? '';
  return (
    privateKey.test(flag) || /^(?:token|api-key|secret|password|credentials?)[-_]file$/i.test(flag)
  );
}

function words(line: string): string[] | null {
  const args: string[] = [];
  let word = '',
    quote = '',
    started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === quote) {
      quote = '';
      continue;
    }
    if (!quote && (ch === '"' || ch === "'")) {
      quote = ch;
      started = true;
      continue;
    }
    if (!quote && /\s/.test(ch)) {
      if (started) args.push(word);
      word = '';
      started = false;
      continue;
    }
    if (!quote && /[|&;<>\x60]/.test(ch)) return null;
    const next = line[i + 1];
    if (
      ch === '\\' &&
      quote !== "'" &&
      next &&
      (next === quote || (!quote && /[\s"'\\]/.test(next)))
    ) {
      word += next;
      i++;
    } else word += ch;
    started = true;
  }
  if (quote) return null;
  if (started) args.push(word);
  return args.length ? args : null;
}

function check(draft: unknown): Result {
  const result = McpServerDraft.safeParse(draft);
  return result.success ? { draft: result.data } : invalid;
}
function http(url: string, name?: string, auth: unknown = { kind: 'none' }): Result {
  try {
    const parsed = new URL(url);
    if (
      parsed.username ||
      parsed.password ||
      [...parsed.searchParams.keys()].some((k) => privateKey.test(k))
    )
      return refused;
    return check({
      ...common,
      transport: 'http',
      url: parsed.href,
      auth,
      name: name ?? parsed.hostname,
    });
  } catch {
    return invalid;
  }
}
function stdio(argv: unknown[], name?: string): Result {
  if (!argv.every((arg): arg is string => typeof arg === 'string') || !argv[0]) return invalid;
  if (argv.some(privateArg)) return refused;
  return check({ ...common, transport: 'stdio', name: name ?? basename(argv[0]), argv });
}
export function parseMcpAddInput(value: string): Result {
  const input = value.trim();
  if (!input || input.length > 32768) return invalid;
  if (input.startsWith('{')) {
    let data: unknown;
    try {
      data = JSON.parse(input);
    } catch {
      return invalid;
    }
    if (!object(data)) return invalid;
    if (hasPrivateField(data)) return refused;
    let name: string | undefined;
    if ('mcpServers' in data) {
      if (Object.keys(data).length !== 1 || !object(data.mcpServers)) return invalid;
      const entries = Object.entries(data.mcpServers);
      if (entries.length !== 1 || !entries[0]) return invalid;
      [name, data] = entries[0];
    }
    if (!object(data)) return invalid;
    if (name === undefined && typeof data.name === 'string') name = data.name;
    const transport = data.transport ?? data.type;
    if (
      typeof data.url === 'string' &&
      (!transport || transport === 'http' || transport === 'streamable-http') &&
      Object.keys(data).every((key) => ['type', 'transport', 'name', 'url', 'auth'].includes(key))
    )
      return http(data.url, name, data.auth);
    if (
      (!transport || transport === 'stdio') &&
      Object.keys(data).every((key) =>
        ['type', 'transport', 'name', 'command', 'args'].includes(key),
      ) &&
      typeof data.command === 'string' &&
      (data.args === undefined || Array.isArray(data.args))
    )
      return stdio([data.command, ...(data.args ?? [])], name);
    return invalid;
  }
  if (/^[a-z][a-z+.-]*:\/\//i.test(input)) return http(input);
  const argv = words(input);
  return argv ? stdio(argv) : invalid;
}

export type RoleTarget = ProjectMcpRoleChange['target'];
export const assistant: RoleTarget = { kind: 'conversation_lead' };
export const roleKey = (target: RoleTarget) =>
  target.kind === 'conversation_lead'
    ? 'assistant'
    : JSON.stringify([target.corralId, target.roleId]);
