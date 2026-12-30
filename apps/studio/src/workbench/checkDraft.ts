import type { VerifyCommand } from '@corral/client';
import {
  CheckRegistrationCandidate,
  PROJECT_TOOL_LIMITS,
  WORKSPACE_CHECKS_MAX,
} from '@corral/contracts';
import type { enMessages } from '@corral/react';

type Command = Pick<VerifyCommand, 'argv'>;
export const sameArguments = (a: Command, b: Command) =>
  JSON.stringify(a.argv) === JSON.stringify(b.argv);

type Problem = { reason: keyof typeof enMessages.Files.checkErrors.reason; max?: number };
export type InvalidChecks = {
  lines: (Problem & { line: number })[];
  over: number;
  firstLine: number;
};

function parseCheck(line: string, ordinal: number): VerifyCommand | Problem {
  const at = line.indexOf('=');
  if (at < 0) return { reason: 'format' };
  const name = line.slice(0, at).trim();
  if (!name) return { reason: 'name' };
  const { nameLength, argumentLength, parts } = PROJECT_TOOL_LIMITS;
  if (name.length > nameLength) return { reason: 'nameLength', max: nameLength };
  const argv: string[] = [];
  for (const token of line.slice(at + 1).matchAll(/"((?:[^"]|"")*)"|'([^']*)'|(\S+)/g)) {
    const [, double, single, bare] = token;
    if (bare?.startsWith('"') || bare?.startsWith("'")) return { reason: 'quote' };
    argv.push(double?.replaceAll('""', '"') ?? single ?? bare ?? '');
  }
  if (!argv.length) return { reason: 'command' };
  if (argv.includes('')) return { reason: 'emptyArgument' };
  if (argv.length > parts) return { reason: 'parts', max: parts };
  if (argv.some((arg) => arg.length > argumentLength))
    return { reason: 'argumentLength', max: argumentLength };
  if (line.includes('\0')) return { reason: 'nul' };
  return { id: `check_${ordinal}`, name, argv, timeoutMs: 10 * 60_000 };
}

export function parseChecks(text: string): {
  commands: VerifyCommand[];
  invalid: InvalidChecks | null;
} {
  const commands: VerifyCommand[] = [];
  const lines: InvalidChecks['lines'] = [];
  let count = 0;
  let firstExcess = 0;
  for (const [index, line] of text.split('\n').entries()) {
    if (!line.trim()) continue;
    count++;
    if (count === WORKSPACE_CHECKS_MAX + 1) firstExcess = index + 1;
    const parsed = parseCheck(line, count);
    if ('reason' in parsed) lines.push({ line: index + 1, ...parsed });
    else commands.push(parsed);
  }
  const firstLine = lines[0]?.line ?? firstExcess;
  return {
    commands,
    invalid: firstLine
      ? { lines, firstLine, over: Math.max(0, count - WORKSPACE_CHECKS_MAX) }
      : null,
  };
}

function formatArgument(value: string) {
  if (!/\s|^["']/.test(value)) return value;
  if (value.includes('"') && !value.includes("'")) return `'${value}'`;
  return `"${value.replaceAll('"', '""')}"`;
}

export const formatChecks = (checks: readonly Pick<VerifyCommand, 'name' | 'argv'>[]) =>
  checks.map((c) => `${c.name} = ${c.argv.map(formatArgument).join(' ')}`).join('\n');

export function keepSavedChecks(commands: VerifyCommand[], saved: VerifyCommand[]) {
  const available = [...saved];
  const retained = commands.map(({ name, argv }) => {
    const index = available.findIndex((c) => c.name === name && sameArguments(c, { argv }));
    return index < 0 ? null : available.splice(index, 1)[0];
  });
  for (const check of available) {
    if (!check.preparation) continue;
    const sameCommand = (candidate: VerifyCommand) => sameArguments(candidate, check);
    const matches = commands.filter(sameCommand);
    if (matches.length === 1 && saved.filter(sameCommand).length === 1) {
      const renamed = matches[0]!;
      retained[commands.indexOf(renamed)] = { ...check, name: renamed.name };
    }
  }
  const used = new Set(
    [...retained, ...available.filter((check) => check.preparation)].map((c) => c?.id),
  );
  return commands.map((command, i) => {
    const existing = retained[i];
    if (existing) return existing;
    let ordinal = i + 1;
    while (used.has(command.id)) command.id = `check_${++ordinal}`;
    used.add(command.id);
    return command;
  });
}

export type AppendedCheck =
  | { ok: true; text: string; line: number }
  | { ok: false; reason: 'invalid' | 'limit' }
  | { ok: false; reason: 'duplicate'; line: number };

export function appendCheck(text: string, candidate: CheckRegistrationCandidate): AppendedCheck {
  const added = formatChecks([candidate]);
  const read = parseChecks(added);
  const [command] = read.commands;
  if (
    !CheckRegistrationCandidate.safeParse(candidate).success ||
    read.invalid ||
    read.commands.length !== 1 ||
    command?.name !== candidate.name ||
    !sameArguments(command, candidate)
  )
    return { ok: false, reason: 'invalid' };
  const lines = text.split('\n');
  const same = lines.findIndex((line) =>
    parseChecks(line).commands.some((check) => sameArguments(check, candidate)),
  );
  if (same >= 0) return { ok: false, reason: 'duplicate', line: same };
  if (lines.filter((line) => line.trim()).length >= WORKSPACE_CHECKS_MAX)
    return { ok: false, reason: 'limit' };
  const kept = !text || text.endsWith('\n') ? text : `${text}\n`;
  return { ok: true, text: kept + added, line: kept.split('\n').length - 1 };
}

export function appendChecks(text: string, candidates: readonly CheckRegistrationCandidate[]) {
  let first: number | undefined;
  const added: CheckRegistrationCandidate[] = [];
  let problem: Extract<AppendedCheck, { ok: false }> = { ok: false, reason: 'invalid' };
  for (const candidate of candidates) {
    const next = appendCheck(text, candidate);
    if (!next.ok) {
      if (next.reason !== 'invalid') problem = next;
      if (next.reason === 'limit') break;
      continue;
    }
    first ??= next.line;
    text = next.text;
    added.push(candidate);
  }
  return first === undefined
    ? problem
    : { ok: true as const, text, line: first, added, limited: problem.reason === 'limit' };
}
