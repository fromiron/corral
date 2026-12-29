import type { RegressionEval } from '@corral/contracts';
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  shortTree,
  Textarea,
  useProvenanceLabels,
} from '@corral/react/components';
import { type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { failureText } from './automation.ts';
import { evalId } from './harnessProposal.ts';

export interface EvalContext {
  sessionId: string;
  runId: string;
  runNumber: number | null;
  stepId: string | null;
  stepName: string;
  name: string;
  whatWentWrong: string;
  passesWhen: string;
}

interface Form {
  context: EvalContext;
  name: string;
  passesWhen: string;
  baseTree: string | null;
  observedSha: string | null;
  saved: RegressionEval | null;
}

export function useRegressionEval(now: () => number = Date.now): {
  begin: (load: () => Promise<EvalContext>) => void;
  dialog: ReactNode;
} {
  const { automation, workspaces } = useServices();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const begin = (load: () => Promise<EvalContext>) => {
    setOpen(true);
    setForm(null);
    setError('');
    setBusy(true);
    void load()
      .then(async (context) => {
        const snapshots = await (
          workspaces?.runSnapshots(context.sessionId) ?? Promise.resolve([])
        ).catch(() => []);
        const tree = (phase: 'start' | 'end') =>
          snapshots.find((item) => item.runId === context.runId && item.phase === phase)?.tree ??
          null;
        setForm({
          context,
          name: context.name,
          passesWhen: context.passesWhen,
          baseTree: tree('start'),
          observedSha: tree('end'),
          saved: null,
        });
      })
      .catch((failure: unknown) => setError(failureText(failure)))
      .finally(() => setBusy(false));
  };
  const save = async (current: Form) => {
    if (!automation) return;
    setBusy(true);
    setError('');
    try {
      const { context } = current;
      const saved = await automation.createRegressionEval(context.sessionId, {
        id: evalId(current.name, now()),
        name: current.name.trim(),
        source: {
          runId: context.runId,
          ...(context.stepId ? { stepId: context.stepId } : {}),
          ...(current.baseTree ? { baseTree: current.baseTree } : {}),
          ...(current.observedSha ? { observedSha: current.observedSha } : {}),
        },
        whatWentWrong: context.whatWentWrong,
        passesWhen: current.passesWhen.trim(),
      });
      setForm({ ...current, saved });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const dialog = open ? (
    <EvalDialog
      form={form}
      busy={busy}
      error={error}
      onChange={(change) => setForm(form ? { ...form, ...change } : form)}
      onClose={() => {
        setOpen(false);
        setForm(null);
      }}
      onSave={() => {
        if (form) void save(form);
      }}
    />
  ) : null;
  return { begin, dialog };
}

function EvalDialog({
  form,
  busy,
  error,
  onChange,
  onClose,
  onSave,
}: {
  form: Form | null;
  busy: boolean;
  error: string;
  onChange: (change: Partial<Pick<Form, 'name' | 'passesWhen'>>) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const t = useTranslations('Evals');
  const ts = useTranslations('SettingsDialog');
  const te = useTranslations('EditProposals');
  const tl = useTranslations('Artifact');
  const saved = form?.saved ?? null;
  const ready = Boolean(
    form?.name.trim() && form.passesWhen.trim() && form.context.whatWentWrong.trim(),
  );
  const failure = error ? (
    <p role="alert" className="text-destructive">
      {error}
    </p>
  ) : null;
  const dismiss = (
    <Button variant="tertiary" disabled={busy} onClick={onClose}>
      {saved ? te('close') : ts('dismiss')}
    </Button>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="lg" className="flex max-h-[90dvh] flex-col gap-3 overflow-auto">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
        </DialogHeader>
        {form ? (
          <form
            className="flex flex-col gap-3 text-body"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready && !busy && !saved) onSave();
            }}
          >
            <EvalFields form={form} locked={busy || Boolean(saved)} onChange={onChange} />
            <p className="text-caption text-muted-foreground">{t('note')}</p>
            {saved ? <SavedLine saved={saved} /> : null}
            {failure}
            <DialogFooter className="flex-wrap">
              {dismiss}
              {saved ? null : (
                <Button type="submit" disabled={busy || !ready}>
                  {t('save')}
                </Button>
              )}
            </DialogFooter>
          </form>
        ) : (
          <>
            <p role="status" className="text-caption text-muted-foreground empty:hidden">
              {busy ? tl('loading') : ''}
            </p>
            {failure}
            <DialogFooter>{dismiss}</DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function EvalFields({
  form,
  locked,
  onChange,
}: {
  form: Form;
  locked: boolean;
  onChange: (change: Partial<Pick<Form, 'name' | 'passesWhen'>>) => void;
}) {
  const t = useTranslations('Evals');
  const { observed } = useProvenanceLabels();
  const nameId = useId();
  const expectId = useId();
  const { context } = form;
  return (
    <fieldset disabled={locked} className="flex min-w-0 flex-col gap-3">
      <label htmlFor={nameId} className="flex flex-col gap-1">
        {t('name')}
        <Input
          id={nameId}
          value={form.name}
          onChange={(event) => onChange({ name: event.target.value })}
        />
      </label>
      <div className="flex flex-col gap-1">
        <span>{t('from')}</span>
        <p className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          <span>
            {t('fromRun', { number: context.runNumber ?? context.runId, step: context.stepName })}
          </span>
          {form.baseTree ? (
            <Badge color="gray" data-provenance="observed">
              {observed(shortTree(form.baseTree))}
            </Badge>
          ) : (
            <span data-provenance="none">{t('noFiles')}</span>
          )}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <span>{t('wrong')}</span>
        <section
          aria-label={t('wrong')}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a long quote scrolls inside itself and must be reachable by keyboard
          tabIndex={0}
          className="max-h-40 overflow-auto"
        >
          <blockquote className="m-0 border-l-2 border-border pl-3 text-muted-foreground whitespace-pre-wrap wrap-anywhere">
            {context.whatWentWrong}
          </blockquote>
        </section>
      </div>
      <label htmlFor={expectId} className="flex flex-col gap-1">
        {t('expect')}
        <Textarea
          id={expectId}
          rows={4}
          value={form.passesWhen}
          onChange={(event) => onChange({ passesWhen: event.target.value })}
        />
      </label>
    </fieldset>
  );
}

function SavedLine({ saved }: { saved: RegressionEval }) {
  const t = useTranslations('Evals');
  const tb = useTranslations('ProofBrief.checks.verdict');
  return (
    <p role="status" data-eval-saved className="flex flex-wrap items-center gap-2">
      <span>{t('saved', { path: `.corral/evals/${saved.id}.json` })}</span>
      <Badge color="gray" data-eval-status={saved.status}>
        {tb('not_run')}
      </Badge>
    </p>
  );
}
