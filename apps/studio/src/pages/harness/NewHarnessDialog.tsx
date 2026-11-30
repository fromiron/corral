import {
  Button,
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  InputField,
  InputGroup,
} from '@corral/react/design-kit';
import { type RefObject, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useSettingsForm } from '../../workbench/SettingsLifecycle.tsx';

export function NewHarnessDialog({
  busy,
  error,
  opener,
  onCreate,
  onClose,
}: {
  busy: boolean;
  error: string;
  opener: RefObject<HTMLButtonElement | null>;
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations('Harness');
  const r = useTranslations('Resources');
  const [name, setName] = useState('');
  const nameField = useRef<HTMLDivElement | null>(null);
  const confirmLeave = useSettingsForm({ dirty: name !== '', pending: busy });
  async function close(event?: Event) {
    if (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229)) return;
    if (busy || !(await confirmLeave())) return;
    onClose();
  }
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        details.cancel();
        void close(details.event);
      }}
    >
      <DialogPopup
        className="w-[min(95vw,560px)]"
        initialFocus={() => nameField.current?.querySelector('input') ?? true}
        finalFocus={opener}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && name.trim()) onCreate(name.trim());
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('newProfile')}</DialogTitle>
          </DialogHeader>
          <InputGroup className="w-full">
            <InputField
              ref={nameField}
              index={0}
              label={t('name')}
              value={name}
              onChange={setName}
              required
              disabled={busy}
            />
          </InputGroup>
          {error ? (
            <p role="alert" className="mt-4 text-body text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter className="flex-wrap">
            <Button variant="tertiary" disabled={busy} onClick={() => void close()}>
              {r('cancel')}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {t('create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
