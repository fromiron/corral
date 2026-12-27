import type { VerifyCommand } from '@corral/client';
import { PROJECT_TOOL_LIMITS, WORKSPACE_CHECKS_MAX } from '@corral/contracts';
import type { enMessages } from '@corral/react';
import { Button, cn, Switch, Textarea } from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { INSTALL, touchTarget } from '../workbench/CheckPreparation.tsx';
import { SettingsGroup } from '../workbench/SettingsGroup.tsx';
import { useSettingsRowTarget } from '../workbench/settingsRowTarget.ts';

const SHOWN_ERRORS = 5;
type Problem = { reason: keyof typeof enMessages.Files.checkErrors.reason; max?: number };
type InvalidChecks = {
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

function parseChecks(text: string): { commands: VerifyCommand[]; invalid: InvalidChecks | null } {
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

const formatChecks = (checks: VerifyCommand[]) =>
  checks.map((c) => `${c.name} = ${c.argv.map(formatArgument).join(' ')}`).join('\n');

function keepSavedChecks(commands: VerifyCommand[], saved: VerifyCommand[]) {
  const available = [...saved];
  const retained = commands.map(({ name, argv }) => {
    const index = available.findIndex(
      (c) => c.name === name && JSON.stringify(c.argv) === JSON.stringify(argv),
    );
    return index < 0 ? null : available.splice(index, 1)[0];
  });
  for (const check of available) {
    if (!check.preparation) continue;
    const sameCommand = (candidate: VerifyCommand) =>
      JSON.stringify(candidate.argv) === JSON.stringify(check.argv);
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

export function ChecksEditor({
  saved,
  draft,
  pending,
  preparable,
  onChange,
  onSave,
}: {
  saved: VerifyCommand[];
  draft: string | null;
  pending: boolean;
  preparable: boolean;
  onChange(value: string): void;
  onSave(commands: VerifyCommand[]): void;
}) {
  const t = useTranslations('Files');
  const field = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const hintId = useId();
  const target = useSettingsRowTarget();
  const [errors, setErrors] = useState<InvalidChecks | null>(null);
  const [prepared, setPrepared] = useState<VerifyCommand[] | null>(null);
  const known = (draft !== null && prepared) || saved;
  const checks = draft === null ? saved : keepSavedChecks(parseChecks(draft).commands, known);
  function edit(text: string) {
    if (draft === null) setPrepared(null);
    onChange(text);
    if (errors) setErrors(parseChecks(text).invalid);
  }
  function togglePreparation(id: string) {
    const next = checks.map((check) => {
      if (check.id !== id) return check;
      const { preparation, ...rest } = check;
      return preparation ? rest : { ...rest, preparation: 'pnpm_frozen' as const };
    });
    setPrepared([...next, ...known.filter((old) => !next.some((check) => check.id === old.id))]);
    if (draft === null) onChange(formatChecks(saved));
  }
  function save() {
    if (draft === null) return;
    const { invalid } = parseChecks(draft);
    if (!invalid) return onSave(checks);
    setErrors(invalid);
    const lines = draft.split('\n');
    const start = lines
      .slice(0, invalid.firstLine - 1)
      .reduce((offset, line) => offset + line.length + 1, 0);
    field.current?.focus({ preventScroll: true });
    field.current?.setSelectionRange(start, start + (lines[invalid.firstLine - 1]?.length ?? 0));
  }
  return (
    <SettingsGroup
      {...target('checks')}
      title={t('checksHeading')}
      bare
      aside={
        <Button variant="tertiary" type="button" disabled={draft === null} onClick={save}>
          {t('saveChecks')}
        </Button>
      }
    >
      <p className="text-caption text-muted-foreground">{t('checksHint')}</p>
      <Textarea
        ref={field}
        rows={3}
        value={draft ?? formatChecks(saved)}
        placeholder={t('checksPlaceholder')}
        onChange={(event) => edit(event.target.value)}
        spellCheck={false}
        aria-label={t('checksHeading')}
        aria-invalid={errors ? true : undefined}
        aria-describedby={errors ? errorId : undefined}
        className="font-mono"
      />
      {errors ? (
        <div role="alert" id={errorId} className="text-caption text-danger">
          <p>
            {errors.lines.length
              ? t('checkErrors.heading', { count: errors.lines.length })
              : t('checkErrors.notSaved')}
          </p>
          {errors.over ? (
            <p>{t('checkErrors.limit', { max: WORKSPACE_CHECKS_MAX, over: errors.over })}</p>
          ) : null}
          {errors.lines.length ? (
            <ul>
              {errors.lines.slice(0, SHOWN_ERRORS).map(({ line, reason, max }) => (
                <li key={line}>
                  {t('checkErrors.line', {
                    line,
                    reason: t(`checkErrors.reason.${reason}`, max ? { max } : undefined),
                  })}
                </li>
              ))}
            </ul>
          ) : null}
          {errors.lines.length > SHOWN_ERRORS ? (
            <p>{t('checkErrors.more', { count: errors.lines.length - SHOWN_ERRORS })}</p>
          ) : null}
        </div>
      ) : null}
      {preparable && checks.length ? (
        <fieldset aria-describedby={hintId} className="m-0 min-w-0 border-0 p-0">
          <legend className="p-0 text-body text-foreground">{t('preparation.heading')}</legend>
          <p id={hintId} className="mt-1 mb-2 text-caption text-muted-foreground wrap-anywhere">
            {t('preparation.hint', INSTALL)}
          </p>
          {checks.map((check) => (
            <Switch
              key={check.id}
              label={check.name}
              checked={check.preparation === 'pnpm_frozen'}
              disabled={pending}
              onToggle={() => togglePreparation(check.id)}
              className={cn('w-fit max-w-full px-0 wrap-anywhere', touchTarget)}
            />
          ))}
        </fieldset>
      ) : null}
    </SettingsGroup>
  );
}
