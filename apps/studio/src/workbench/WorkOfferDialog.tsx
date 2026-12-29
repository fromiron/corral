import type { AssistantProposal } from '@corral/contracts';
import { useFailureText } from '@corral/react';
import {
  BusyStatus,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  ScrollArea,
  Switch,
  Textarea,
} from '@corral/react/components';
import { type FormEvent, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { Labelled } from './MeetingBotEditor.tsx';
import { useMeetingModels } from './meetingModels.tsx';
import { PermissionModePicker } from './PermissionModePicker.tsx';

type Work = Extract<AssistantProposal, { kind: 'work' }>;

export function WorkOfferDialog({
  proposal,
  start,
  onClose,
}: {
  proposal: Work;
  start(work: Work): Promise<void>;
  onClose(): void;
}) {
  const t = useTranslations('Assistant.offer');
  const words = useTranslations('Meetings');
  const place = useTranslations('Composer.workPlace');
  const failureText = useFailureText();
  const { harnesses } = useServices();
  const [draft, setDraft] = useState(proposal);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const models = useMeetingModels(busy);
  const change = (patch: Partial<Work>) => setDraft((now) => ({ ...now, ...patch }));
  const title = draft.title.trim();
  const request = draft.request.trim();
  const ready = Boolean(title && request && models.isAvailable(draft.choice));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      await start({ ...draft, title, request });
      onClose();
    } catch (failure) {
      setProblem(failureText(failure));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent size="lg" position="top" className="origin-top overflow-hidden">
        <form
          className="grid max-h-[calc(88dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] text-body"
          onSubmit={submit}
        >
          <DialogHeader>
            <DialogTitle>{t('editWork')}</DialogTitle>
          </DialogHeader>
          <ScrollArea scrollFade className="-mx-4 -my-1 h-auto min-h-0 w-[calc(100%+2rem)]">
            <div className="flex flex-col gap-4 px-4 py-1">
              <Labelled label={t('title')}>
                <Input
                  value={draft.title}
                  maxLength={100}
                  required
                  onChange={(event) => change({ title: event.target.value })}
                />
              </Labelled>
              <Labelled label={t('request')}>
                <Textarea
                  value={draft.request}
                  maxLength={20_000}
                  rows={6}
                  required
                  onChange={(event) => change({ request: event.target.value })}
                />
              </Labelled>
              <div className="flex min-w-0 flex-col gap-1">
                <span aria-hidden className="pl-2.5 text-muted-foreground">
                  {words('modelLabel')}
                </span>
                {models.field(words('modelLabel'), draft.choice, (choice) => change({ choice }))}
              </div>
              <PermissionModePicker
                variant="field"
                labelClassName="pl-2.5 text-muted-foreground"
                projectId={draft.projectId}
                harnesses={harnesses ?? null}
                value={draft.permissionMode}
                disabled={busy}
                onChange={(permissionMode) =>
                  setDraft(({ permissionMode: _before, ...rest }) =>
                    permissionMode ? { ...rest, permissionMode } : rest,
                  )
                }
              />
              {proposal.workingCopy ? (
                <Switch
                  label={place('worktree')}
                  checked={draft.workingCopy}
                  disabled={busy}
                  onToggle={() => change({ workingCopy: !draft.workingCopy })}
                />
              ) : null}
            </div>
          </ScrollArea>
          <div>
            {problem ? (
              <p role="alert" className="m-0 mt-4 text-destructive wrap-anywhere">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="tertiary" disabled={busy} onClick={onClose}>
                {words('cancel')}
              </Button>
              <Button type="submit" loading={busy} disabled={!ready}>
                {t('work')}
              </Button>
              <BusyStatus busy={busy}>{t('busy')}</BusyStatus>
            </DialogFooter>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
