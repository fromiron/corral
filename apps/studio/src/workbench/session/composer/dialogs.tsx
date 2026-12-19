import type { TextAttachment } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useModalConfirmation } from '../../modalConfirmation.ts';
import { useSettingsNavigation } from '../../navigation.ts';
import { ProjectMaterialPicker } from '../../ProjectMaterials.tsx';

// The dialogs the composer opens: project materials, the models a request uses, and the
// confirmation before stopping a run.

/** Picks project materials as text attachments. */
export function MaterialsDialog({
  open,
  onOpenChange,
  epoch,
  projectId,
  value,
  onChange,
  onBusyChange,
  disabled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  epoch: number;
  projectId: string;
  value: TextAttachment[];
  onChange: (value: TextAttachment[]) => void;
  onBusyChange: (busy: boolean) => void;
  disabled: boolean;
}) {
  const materialMessages = useTranslations('Materials');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{materialMessages('attachPlaceholder')}</DialogTitle>
          <DialogDescription>{materialMessages('hint')}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {open ? (
            <ProjectMaterialPicker
              key={epoch}
              projectId={projectId}
              value={value}
              onChange={(next) => {
                onChange(next);
                onOpenChange(false);
              }}
              onBusyChange={onBusyChange}
              disabled={disabled}
            />
          ) : null}
        </DialogPanel>
      </DialogContent>
    </Dialog>
  );
}

export function ModelsDialog({
  open,
  onOpenChange,
  runMode,
  model,
  serverMode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runMode: 'mock' | 'live';
  model: string;
  serverMode: boolean;
}) {
  const tc = useTranslations('Composer');
  const navigation = useSettingsNavigation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tc('models.title')}</DialogTitle>
          <DialogDescription>
            {runMode === 'live' ? tc('models.liveNote') : tc('models.mockNote')}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <p className="text-body text-muted-foreground" data-testid="session-model">
            {model}
          </p>
        </DialogPanel>
        <DialogFooter>
          {serverMode ? (
            <Button render={<Link {...navigation.link('models')} />}>
              {tc('models.settings')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Asks before cancelling the session's run. */
export function StopRunDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const tr = useTranslations('RunCommands');
  // While it is up, global shortcuts and the panel's actions are held back.
  useModalConfirmation(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr('cancelRunQuestion')}</DialogTitle>
          <DialogDescription>
            {tr('cancelRunExplain')} {tr('cancelNotSent')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="tertiary" onClick={() => onOpenChange(false)}>
            {tr('keepRunning')}
          </Button>
          <Button
            variant="primary"
            tone="destructive"
            onClick={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            {tr('confirmCancelRun')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
