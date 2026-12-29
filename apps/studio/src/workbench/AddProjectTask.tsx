import { ApiError } from '@corral/client';
import type { DefineProjectTask } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
  InputField,
  InputGroup,
} from '@corral/react/components';
import { type FormEvent, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { newCommandId } from '../sessionActions.ts';
import { useProjectTaskCommands } from './projectTasksData.ts';

export function AddProjectTask({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  const t = useTranslations('DevTasks');
  const project = useTranslations('Projects');
  const commands = useTranslations('RunCommands');
  const failure = useTranslations('Failure');
  const materials = useTranslations('Materials');
  const api = useProjectTaskCommands(projectId);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<DefineProjectTask | null>(null);
  function close() {
    setOpen(false);
    setName('');
    setCommand('');
    setError(null);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    const named = name.trim(),
      text = command.trim();
    if (saving || !named || !text) return;
    setSaving(true);
    setError(null);
    try {
      if (!pending.current || pending.current.name !== named || pending.current.command !== text) {
        const { revision } = await api.read();
        pending.current = {
          commandId: newCommandId(),
          expectedRevision: revision,
          name: named,
          command: text,
        };
      }
      await api.define(pending.current);
      pending.current = null;
      onSaved();
      close();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status < 500) pending.current = null;
      const code = cause instanceof ApiError ? cause.code : null;
      setError(
        code === 'REVISION_CONFLICT' || code === 'TARGET_NOT_FOUND' || code === 'CAPABILITY_DENIED'
          ? failure(`code.${code}`)
          : materials('saveFailed'),
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (next) setOpen(true);
        else close();
      }}
    >
      <DialogTrigger
        render={
          <Button size="compact" variant="ghost">
            {t('add')}
          </Button>
        }
      />
      <DialogContent>
        <form onSubmit={(event) => void save(event)}>
          <DialogHeader>
            <DialogTitle>{t('add')}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <InputGroup className="w-full">
              <InputField
                index={0}
                label={project('nameLabel')}
                value={name}
                onChange={setName}
                maxLength={200}
                required
                disabled={saving}
              />
              <InputField
                index={1}
                label={commands('command')}
                value={command}
                onChange={setCommand}
                maxLength={32768}
                required
                disabled={saving}
              />
            </InputGroup>
            {error ? (
              <p role="alert" className="text-caption text-destructive">
                {error}
              </p>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" type="button" onClick={close} disabled={saving}>
              {project('cancel')}
            </Button>
            <Button type="submit" disabled={saving || !name.trim() || !command.trim()}>
              {project('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
