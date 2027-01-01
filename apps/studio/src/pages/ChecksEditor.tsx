import type { VerifyCommand } from '@corral/client';
import { type CheckRegistrationCandidate, WORKSPACE_CHECKS_MAX } from '@corral/contracts';
import { Button, cn, focusRing, Switch, Textarea } from '@corral/react/components';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'use-intl';
import { INSTALL, touchTarget } from '../workbench/CheckPreparation.tsx';
import {
  appendCheck,
  appendChecks,
  formatChecks,
  type InvalidChecks,
  keepSavedChecks,
  parseChecks,
  sameArguments,
} from '../workbench/checkDraft.ts';
import { takeCheck } from '../workbench/checkHandoff.ts';
import { commandLine } from '../workbench/commandLine.ts';
import { useSettingsNavigation } from '../workbench/navigation.ts';
import { SettingsGroup } from '../workbench/SettingsGroup.tsx';
import { focusSettingsRow, useSettingsRowTarget } from '../workbench/settingsRowTarget.ts';

const SHOWN_ERRORS = 5;
type Notice = Extract<ReturnType<typeof appendCheck>, { ok: false }>['reason'];

export function ChecksEditor({
  projectId,
  bindingId,
  checksRevision,
  saved,
  draft,
  pending,
  preparable,
  candidates,
  conflict,
  onChange,
  onKeep,
  onDiscard,
  onSave,
}: {
  projectId: string;
  bindingId: string;
  checksRevision: number;
  saved: VerifyCommand[];
  draft: string | null;
  pending: boolean;
  preparable: boolean;
  candidates: readonly CheckRegistrationCandidate[];
  conflict: VerifyCommand[] | null;
  onChange(value: string): void;
  onKeep(): void;
  onDiscard(): void;
  onSave(commands: VerifyCommand[]): void;
}) {
  const t = useTranslations('Files');
  const field = useRef<HTMLTextAreaElement>(null);
  const errorId = useId();
  const hintId = useId();
  const suggestedId = useId();
  const target = useSettingsRowTarget();
  const { candidate: reference } = useSettingsNavigation();
  const [errors, setErrors] = useState<InvalidChecks | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [inserted, setInserted] = useState(0);
  const [prepared, setPrepared] = useState<VerifyCommand[] | null>(null);
  const known = (draft !== null && prepared) || saved;
  const checks = draft === null ? saved : keepSavedChecks(parseChecks(draft).commands, known);
  const text = draft ?? formatChecks(saved);
  const suggested = saved.length
    ? []
    : candidates.filter((candidate) => appendCheck(text, candidate).ok);
  function selectLine(index: number) {
    const area = field.current;
    if (!area) return;
    const lines = area.value.split('\n');
    const start = lines.slice(0, index).reduce((offset, line) => offset + line.length + 1, 0);
    area.focus({ preventScroll: true });
    area.setSelectionRange(start, start + (lines[index]?.length ?? 0));
    if (index === lines.length - 1) area.scrollTop = area.scrollHeight;
  }
  function edit(value: string) {
    if (draft === null) setPrepared(null);
    onChange(value);
    setInserted(0);
    setNotice(null);
    if (errors) setErrors(parseChecks(value).invalid);
  }
  function append(offered: readonly CheckRegistrationCandidate[], manifest = false) {
    const added = appendChecks(text, offered);
    if (added.ok) {
      flushSync(() => {
        edit(added.text);
        if (manifest) setInserted(added.added.length);
        if (added.limited) setNotice('limit');
        setPrepared(
          known.map((check) => {
            if (!added.added.some((candidate) => sameArguments(check, candidate))) return check;
            const { preparation: _preparation, ...rest } = check;
            return rest;
          }),
        );
      });
      return selectLine(added.line);
    }
    flushSync(() => setNotice(added.reason));
    if (added.reason === 'duplicate') selectLine(added.line);
    else field.current?.focus({ preventScroll: true });
  }
  function arrive(node: HTMLTextAreaElement | null) {
    field.current = node;
    const offer = node && takeCheck(reference, projectId, bindingId, checksRevision);
    if (offer && !pending && !conflict)
      queueMicrotask(() => {
        if (field.current === node && node?.isConnected) append(offer.candidates, offer.manifest);
      });
  }
  function togglePreparation(id: string) {
    setInserted(0);
    const next = checks.map((check) => {
      if (check.id !== id) return check;
      const { preparation, ...rest } = check;
      return preparation ? rest : { ...rest, preparation: 'pnpm_frozen' as const };
    });
    setPrepared([...next, ...known.filter((old) => !next.some((check) => check.id === old.id))]);
    if (draft === null) onChange(formatChecks(saved));
  }
  function save() {
    if (draft === null || pending) return;
    setInserted(0);
    setNotice(null);
    const { invalid } = parseChecks(draft);
    if (!invalid) return onSave(checks);
    setErrors(invalid);
    selectLine(invalid.firstLine - 1);
  }
  function settle(choice: 'keep' | 'discard') {
    flushSync(() => {
      if (choice === 'keep') onKeep();
      else {
        onDiscard();
        setPrepared(null);
      }
      setInserted(0);
      setErrors(null);
      setNotice(null);
    });
    field.current?.focus({ preventScroll: true });
  }
  return (
    <SettingsGroup
      {...target('checks')}
      title={t('checksHeading')}
      bare
      aside={
        <div className="flex flex-wrap gap-1">
          {draft !== null && !conflict ? (
            <Button
              variant="ghost"
              type="button"
              disabled={pending}
              onClick={() => settle('discard')}
            >
              {t('discardDraft')}
            </Button>
          ) : null}
          <Button
            variant="tertiary"
            type="button"
            disabled={pending || draft === null || conflict !== null}
            onClick={save}
          >
            {t('saveChecks')}
          </Button>
        </div>
      }
    >
      <p className="text-caption text-muted-foreground">{t('checksHint')}</p>
      {conflict ? (
        <div
          role="alert"
          ref={focusSettingsRow}
          data-testid="checks-conflict"
          className={cn(
            'flex min-w-0 flex-col gap-2 rounded-lg fill-group p-3 text-caption',
            focusRing,
          )}
        >
          <p className="m-0 text-warning">{t('checkConflict.heading')}</p>
          {conflict.length ? (
            <>
              <p className="m-0 text-muted-foreground">{t('checkConflict.current')}</p>
              <pre className="m-0 whitespace-pre-wrap font-mono text-foreground wrap-anywhere">
                {formatChecks(conflict)}
              </pre>
            </>
          ) : (
            <p className="m-0 text-muted-foreground">{t('checkConflict.none')}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              type="button"
              className={touchTarget}
              onClick={() => settle('keep')}
            >
              {t('checkConflict.keep')}
            </Button>
            <Button
              variant="tertiary"
              type="button"
              className={touchTarget}
              onClick={() => settle('discard')}
            >
              {t('checkConflict.discard')}
            </Button>
          </div>
        </div>
      ) : null}
      <Textarea
        ref={arrive}
        rows={3}
        value={text}
        placeholder={t('checksPlaceholder')}
        onChange={(event) => edit(event.target.value)}
        spellCheck={false}
        aria-label={t('checksHeading')}
        aria-invalid={errors ? true : undefined}
        aria-describedby={errors ? errorId : undefined}
        className="font-mono"
      />
      {errors ? (
        <div role="alert" id={errorId} className="text-caption text-destructive">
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
      {notice || inserted ? (
        <p
          role="status"
          className={cn(
            'm-0 text-caption wrap-anywhere',
            notice ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          {inserted ? t('draftAdded', { count: inserted, manifest: INSTALL.manifest }) : null}
          {notice ? ' ' + t(`checkNotice.${notice}`, { max: WORKSPACE_CHECKS_MAX }) : null}
        </p>
      ) : null}
      {suggested.length ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <p id={suggestedId} className="m-0 text-caption text-muted-foreground">
            {t('suggestedChecks', INSTALL)}
          </p>
          <ul
            aria-labelledby={suggestedId}
            className="m-0 flex min-w-0 list-none flex-wrap gap-2 p-0"
          >
            {suggested.map((candidate) => (
              <li key={JSON.stringify(candidate)} className="min-w-0">
                <Button
                  type="button"
                  variant="tertiary"
                  disabled={pending}
                  className={cn(
                    'h-auto min-h-8 max-w-full whitespace-normal py-1 text-left wrap-anywhere',
                    touchTarget,
                  )}
                  onClick={() => append([candidate])}
                >
                  {t('addCheck', { command: commandLine(candidate.argv) })}
                </Button>
              </li>
            ))}
          </ul>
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
