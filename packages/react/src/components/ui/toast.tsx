'use client';

import { Toast, type ToastManager } from '@base-ui/react/toast';
import { type ReactNode, useMemo } from 'react';
import { Elevated } from '../../lib/elevated.tsx';
import { focusRing } from '../../lib/focus.ts';
import { fontWeights } from '../../lib/font-weight.ts';
import { useIcons } from '../../lib/icon-context.tsx';
import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

export type ToastTone = 'success' | 'error' | 'attention';

export type ToastMessage = {
  id: string;
  type: ToastTone;
  title: string;
  description?: string;
  actionLabel: string;
  onAction: () => void | Promise<void>;
};

export type ToastLabels = {
  region: string;
  close: string;
};

type Manager = ToastManager<ToastMessage>;

function controls({ add, close }: Pick<Manager, 'add' | 'close'>) {
  return {
    add: (message: ToastMessage) =>
      add({
        id: message.id,
        type: message.type,
        title: message.title,
        description: message.description,
        priority: 'low',
        data: message,
      }),
    close: (id: string) => close(id),
  };
}

export function createCorralToastManager() {
  const manager = Toast.createToastManager<ToastMessage>();
  return { manager, ...controls(manager) };
}

export function useToast() {
  const { add, close } = Toast.useToastManager<ToastMessage>();
  return useMemo(() => controls({ add, close }), [add, close]);
}

export function ToastProvider({
  manager,
  timeout = 6000,
  limit = 3,
  children,
}: {
  manager?: Manager;
  timeout?: number;
  limit?: number;
  children: ReactNode;
}) {
  return (
    <Toast.Provider toastManager={manager} timeout={timeout} limit={limit}>
      {children}
    </Toast.Provider>
  );
}

const tones = {
  success: { icon: 'check', color: 'text-success' },
  error: { icon: 'alert-triangle', color: 'text-destructive' },
  attention: { icon: 'bell', color: 'text-info' },
} as const;

export function ToastViewport({ labels }: { labels: ToastLabels }) {
  const { toasts, close } = Toast.useToastManager<ToastMessage>();
  const visible = toasts.some((toast) => !toast.limited && toast.transitionStatus !== 'ending');
  const icons = useIcons();
  const CloseIcon = icons.x;
  return (
    <Toast.Portal className="fixed right-2 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-40 max-sm:top-[calc(3.5rem+env(safe-area-inset-top))] max-sm:bottom-auto max-h-[calc(100dvh-6rem-env(safe-area-inset-bottom))] scroll-p-1 overflow-y-auto overscroll-contain">
      <Toast.Viewport
        aria-label={labels.region}
        data-corral-region-navigation=""
        className={cn(
          'flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2 transition-none',
          visible && 'm-2',
        )}
        style={visible ? undefined : { width: 0, height: 0, pointerEvents: 'none' }}
      >
        {toasts.map((toast) => {
          const message = toast.data;
          if (!message) return null;
          const tone = tones[message.type];
          const Icon = icons[tone.icon];
          return (
            <Toast.Root
              key={toast.id}
              toast={toast}
              role="group"
              tabIndex={-1}
              swipeDirection={[]}
              hidden={toast.limited || toast.transitionStatus === 'ending'}
              render={({ 'aria-modal': _modal, ...props }) => <Elevated offset={2} {...props} />}
              className={cn(
                'flex items-start gap-1 rounded-xl border border-border p-1 text-foreground data-[limited]:hidden',
                'transition-opacity duration-(--duration-moderate) ease-(--ease-out-soft) data-[starting-style]:opacity-0 motion-reduce:transition-none',
                focusRing,
              )}
            >
              <Toast.Action
                className={cn(
                  'flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-lg p-2 text-start text-body hover:bg-hover active:bg-active',
                  focusRing,
                )}
                onClick={() => {
                  close(toast.id);
                  void message.onAction();
                }}
              >
                <span aria-hidden className={cn('flex h-5 shrink-0 items-center', tone.color)}>
                  <Icon size={16} />
                </span>
                <span className="flex min-w-0 flex-col gap-1 wrap-anywhere">
                  <Toast.Title
                    render={<span />}
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  />{' '}
                  <Toast.Description
                    render={<span />}
                    className="text-caption text-muted-foreground"
                  />
                </span>{' '}
                <span className="sr-only">{message.actionLabel}</span>
              </Toast.Action>
              <Toast.Close
                aria-label={labels.close}
                aria-hidden={false}
                render={<Button variant="ghost" size="icon" className="shrink-0" />}
              >
                <CloseIcon />
              </Toast.Close>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}
