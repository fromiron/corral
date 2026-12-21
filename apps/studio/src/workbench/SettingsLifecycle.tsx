import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@corral/react/components';
import { Link, useBlocker, useRouterState } from '@tanstack/react-router';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';
import { createSettingsTasks } from './settingsTasks.ts';

type Form = { dirty: boolean; pending?: boolean; modal?: boolean; save?: () => Promise<boolean> };
export const SettingsOverlay = createContext(false);
type Entry = { current: Form & { overlay: boolean } };
type Prompt = { forms: Entry[]; resolve: (leave: boolean) => void };
const Context = createContext<{
  active: boolean;
  tasks: ReturnType<typeof createSettingsTasks>;
  forms: Set<Entry>;
  confirm: (only?: Entry[]) => Promise<boolean>;
  prompt: Prompt | null;
  finish: (leave: boolean) => void;
} | null>(null);

export function SettingsLifecycle({ children }: { children: ReactNode }) {
  const services = useServices();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Operation ownership must change with the connected host services.
  const tasks = useMemo(() => createSettingsTasks(), [services]);
  const active = useRouterState({
    select: ({ location }) =>
      location.pathname.startsWith('/settings') ||
      location.pathname === '/library/skills' ||
      Boolean((location.search as Record<string, unknown>).settings),
  });
  const forms = useRef(new Set<Entry>()).current;
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const pending = useRef(false);
  const confirm = async (only?: Entry[]) => {
    const candidates = only ?? [...forms];
    if (candidates.some(({ current }) => current.modal && current.pending)) return false;
    const dirty = candidates.filter((entry) => entry.current.dirty && !entry.current.pending);
    if (!dirty.length) return true;
    if (pending.current) return false;
    pending.current = true;
    return new Promise<boolean>((resolve) => setPrompt({ forms: dirty, resolve }));
  };
  const finish = (leave: boolean) => {
    prompt?.resolve(leave);
    pending.current = false;
    setPrompt(null);
  };
  useBlocker({
    shouldBlockFn: async ({ current, next }) => {
      // The project picker changes preview tools, not the server-owned profile draft.
      if (
        current.pathname === next.pathname &&
        (current.pathname === '/settings/harness' ||
          (current.search as Record<string, unknown>).settings === 'harness')
      ) {
        const {
          projectId: _a,
          settingsProject: _b,
          returnTo: _returnA,
          ...before
        } = current.search as Record<string, unknown>;
        const {
          projectId: _c,
          settingsProject: _d,
          returnTo: _returnB,
          ...after
        } = next.search as Record<string, unknown>;
        if (JSON.stringify(before) === JSON.stringify(after)) return false;
      }
      if (
        current.pathname === next.pathname &&
        JSON.stringify(current.search) === JSON.stringify(next.search)
      )
        return false;
      if (current.pathname !== next.pathname) return !(await confirm());
      const from = current.search as Record<string, unknown>;
      const to = next.search as Record<string, unknown>;
      const keepPage = (from.settings || to.settings) && from.project === to.project;
      const keepOverlay =
        from.settings &&
        from.settings === to.settings &&
        from.settingsProject === to.settingsProject;
      return !(await confirm(
        [...forms].filter(({ current: form }) => (form.overlay ? !keepOverlay : !keepPage)),
      ));
    },
    enableBeforeUnload: () =>
      [...forms].some((entry) => entry.current.dirty || entry.current.pending) ||
      tasks.store.getState().operations.some((op) => op.state === 'pending'),
  });
  return <Context value={{ active, tasks, forms, confirm, prompt, finish }}>{children}</Context>;
}

export function useConfirmSettingsLeave() {
  const lifecycle = useContext(Context);
  const overlay = useContext(SettingsOverlay);
  return () =>
    lifecycle?.confirm([...lifecycle.forms].filter((entry) => entry.current.overlay === overlay)) ??
    Promise.resolve(true);
}

export function useSettingsForm(form: Form) {
  const context = useContext(Context);
  const overlay = useContext(SettingsOverlay);
  const scoped = { ...form, overlay };
  const entry = useRef(scoped);
  entry.current = scoped;
  const forms = context?.active ? context.forms : undefined;
  useEffect(() => {
    forms?.add(entry);
    return () => {
      forms?.delete(entry);
    };
  }, [forms]);
  return () => (context ? context.confirm([entry]) : Promise.resolve(true));
}

/**
 * Register submitted work before starting it; closing its form does not cancel it. A `part`
 * makes its own target under this one, for a list whose rows act on their own.
 */
export function useSettingsTask(target: string) {
  const context = useContext(Context);
  const href = useRouterState({ select: (state) => state.location.href });
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return async <T,>(action: () => Promise<T>, part?: string): Promise<T> => {
    if (!context) return action();
    const name = part ? `${target}:${part}` : target;
    try {
      return await context.tasks.run(name, href, action);
    } finally {
      // The mounted form already shows its result. Retain a receipt only for detached work.
      if (active.current) context.tasks.dismiss(name);
    }
  };
}

export function SettingsLeavePrompt() {
  const context = useContext(Context);
  const t = useTranslations('SettingsDialog');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const prompt = context?.prompt;
  useEffect(() => {
    if (!prompt) setFailed(false);
  }, [prompt]);
  if (!context || !prompt) return null;
  const canSave = prompt.forms.every((entry) => Boolean(entry.current.save));
  return (
    <UnsavedChangesDialog
      title={t('unsaved')}
      description={canSave ? undefined : t('explicitHint')}
      saving={saving}
      failed={failed}
      onSave={
        canSave
          ? async () => {
              setSaving(true);
              setFailed(false);
              let saved = true;
              try {
                for (const entry of prompt.forms)
                  if (entry.current.dirty && !(await entry.current.save?.())) {
                    saved = false;
                    break;
                  }
              } catch {
                saved = false;
              }
              setSaving(false);
              if (saved) context.finish(true);
              else setFailed(true);
            }
          : undefined
      }
      onDiscard={() => context.finish(true)}
      onKeep={() => context.finish(false)}
    />
  );
}

export function UnsavedChangesDialog({
  title,
  description,
  saving = false,
  failed = false,
  onSave,
  onDiscard,
  onKeep,
}: {
  title: string;
  description: string | undefined;
  saving?: boolean;
  failed?: boolean;
  onSave?: (() => void) | undefined;
  onDiscard: () => void;
  onKeep: () => void;
}) {
  const t = useTranslations('SettingsDialog');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onKeep();
      }}
    >
      <DialogContent
        data-settings-guard
        showCloseButton={false}
        className="flex flex-col gap-4 p-6"
      >
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
        {failed ? (
          <p role="alert" className="text-body text-danger">
            {t('saveFailed')}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {onSave ? (
            <Button disabled={saving} onClick={onSave}>
              {t('saveLeave')}
            </Button>
          ) : null}
          <Button variant="tertiary" disabled={saving} onClick={onDiscard}>
            {t('discard')}
          </Button>
          <Button variant="ghost" disabled={saving} onClick={onKeep}>
            {t('keepEditing')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SettingsOperationStatus() {
  const context = useContext(Context);
  if (!context) return null;
  return <OperationStatus tasks={context.tasks} />;
}
function OperationStatus({ tasks }: { tasks: ReturnType<typeof createSettingsTasks> }) {
  const operations = useStore(tasks.store, (state) => state.operations);
  const t = useTranslations('SettingsDialog');
  if (!operations.length) return null;
  return (
    <div
      className="flex max-h-28 shrink-0 flex-col gap-1 overflow-auto border-b border-border bg-background px-4 py-2 text-caption"
      aria-live="polite"
      data-testid="settings-operations"
    >
      {operations.map((op) => (
        <div key={op.target} className="flex flex-wrap items-center gap-2">
          <span>{t(op.state)}</span>
          <Link to={op.href} className="underline">
            {t('reviewTarget')}
          </Link>
          {op.state !== 'pending' ? (
            <Button size="compact" variant="ghost" onClick={() => tasks.dismiss(op.target)}>
              {t('dismiss')}
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Existing idempotency receipts survive closing a form; never use this for credentials. */
export function useSettingsCommand<T>(target: string) {
  const context = useContext(Context);
  const fallback = useRef<T | null>(null);
  return context?.tasks.command<T>(target) ?? fallback;
}
