import {
  Button,
  Collapse,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DisclosureChevron,
  focusRingInset,
  fontWeights,
  ScrollArea,
} from '@corral/react/components';
import { Plus, Trash2 } from '@corral/react/icons';
import type { ReactNode, Ref, RefObject } from 'react';
import { useId, useRef, useState } from 'react';
import { useSettingsForm } from '../../workbench/SettingsLifecycle.tsx';

export function SettingsRow({
  name,
  meta,
  open,
  onToggle,
  control,
  note,
  children,
}: {
  name: string;
  meta: string;
  open: boolean;
  onToggle: () => void;
  control?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const nameId = `${id}name`;
  const metaId = `${id}meta`;
  const details = `${id}details`;
  return (
    <li>
      <div className="relative grid min-h-12 grid-flow-col grid-cols-[minmax(0,1fr)] items-center gap-2 px-4 py-2 transition-colors duration-(--duration-fast) has-[>button:hover]:bg-hover motion-reduce:transition-none">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={details}
          aria-labelledby={`${nameId} ${metaId}`}
          className={`absolute inset-0 cursor-pointer ${focusRingInset}`}
          onClick={onToggle}
        />
        <span className="pointer-events-none flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            id={nameId}
            className="min-w-0 truncate"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {name}
          </span>
          <span id={metaId} className="shrink-0 text-caption text-muted-foreground">
            {meta}
          </span>
        </span>
        {control}
        <DisclosureChevron open={open} className="pointer-events-none" />
      </div>
      {note ? <div className="px-4 pb-2">{note}</div> : null}
      <Collapse id={details} open={open} hideWhenClosed>
        <fieldset aria-labelledby={nameId} className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4">
          {children}
        </fieldset>
      </Collapse>
    </li>
  );
}

export function SettingsRowActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">{children}</div>
  );
}

export function SettingsRowRemove({
  label,
  title,
  description,
  cancelLabel,
  disabled,
  onConfirm,
}: {
  label: string;
  title: string;
  description?: string;
  cancelLabel: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        ref={trigger}
        variant="tertiary"
        tone="destructive"
        size="compact"
        className="ml-auto aria-disabled:opacity-50"
        aria-disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => !disabled && setOpen(true)}
      >
        <Trash2 aria-hidden />
        {label}
      </Button>
      <DialogContent
        finalFocus={trigger}
        initialFocus={cancel}
        showCloseButton={false}
        className="flex flex-col gap-4 p-6"
      >
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        <div className="flex justify-end gap-2">
          <Button ref={cancel} variant="tertiary" onClick={() => setOpen(false)}>
            {cancelLabel}
          </Button>
          <Button
            tone="destructive"
            disabled={disabled}
            onClick={() => {
              if (!open || disabled) return;
              setOpen(false);
              onConfirm();
            }}
          >
            {label}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SettingsListHead({
  title,
  addLabel,
  addRef,
  onAdd,
}: {
  title: string;
  addLabel?: string;
  addRef?: Ref<HTMLButtonElement>;
  onAdd?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h4 className="text-body" style={{ fontVariationSettings: fontWeights.semibold }}>
        {title}
      </h4>
      {addLabel && onAdd ? (
        <Button ref={addRef} variant="tertiary" onClick={onAdd}>
          <Plus size={16} />
          {addLabel}
        </Button>
      ) : null}
    </div>
  );
}

export function SettingsFormDialog({
  title,
  busy,
  error,
  cancelLabel,
  dirty,
  saveBeforeLeave,
  submitLabel,
  submitDisabled,
  returnFocus,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  busy: boolean;
  error: string;
  cancelLabel: string;
  dirty: boolean;
  saveBeforeLeave?: () => Promise<boolean>;
  submitLabel: string;
  submitDisabled: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
}) {
  const confirmLeave = useSettingsForm({
    dirty,
    pending: busy,
    modal: true,
    ...(saveBeforeLeave ? { save: saveBeforeLeave } : {}),
  });
  const dismiss = async () => {
    if (!busy && (!dirty || (await confirmLeave()))) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        details.cancel();
        const event = details.event;
        if (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229)) return;
        void dismiss();
      }}
    >
      <DialogContent
        size="lg"
        showCloseButton={!busy}
        className="overflow-hidden"
        finalFocus={returnFocus}
      >
        <form
          className="grid max-h-[calc(90dvh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (!submitDisabled && !busy) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <ScrollArea
            orientation="both"
            scrollFade
            className="size-full min-h-0 rounded-[inherit] -m-1 h-auto w-[calc(100%+0.5rem)]"
          >
            <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4 p-1">
              {children}
            </fieldset>
          </ScrollArea>
          <div>
            {error ? (
              <p role="alert" className="mt-4 text-body text-danger">
                {error}
              </p>
            ) : null}
            <DialogFooter className="flex-wrap">
              <Button variant="tertiary" disabled={busy} onClick={() => void dismiss()}>
                {cancelLabel}
              </Button>
              <Button type="submit" disabled={busy || submitDisabled}>
                {submitLabel}
              </Button>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
