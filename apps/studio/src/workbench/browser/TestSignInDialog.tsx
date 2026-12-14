import { ProofAuthSelection } from '@corral/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  Input,
  Select,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import type { BrowserBridge } from '../../../../desktop/src/browser-bridge.ts';
import { useServices } from '../../services.tsx';
import { useModalConfirmation } from '../modalConfirmation.ts';
import { useReading } from '../reading.ts';

const names = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export function TestSignInDialog({
  save,
  origin,
  sessionId,
  projectId,
  tabId,
  epoch,
  onClose,
}: {
  save: NonNullable<BrowserBridge['saveProofAuth']>;
  origin: string;
  sessionId: string;
  projectId: string;
  tabId: string;
  epoch: number | undefined;
  onClose: () => void;
}) {
  const t = useTranslations('Browser');
  const { workspaces, harnesses } = useServices();
  const [choice, setChoice] = useState('');
  const [fields, setFields] = useState({
    signedInText: '',
    cookies: '',
    localStorage: '',
    indexedDB: '',
  });
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  useModalConfirmation(true);
  const read = useReading(sessionId, projectId, async () => {
    if (!workspaces || !harnesses) return null;
    const [tree, tools] = await Promise.all([
      workspaces.worktree(sessionId),
      harnesses.projectTools(projectId),
    ]);
    return tree && !tree.removedAt && !tree.missing && tools?.visualScenarios?.length
      ? { tree, scenarios: tools.visualScenarios }
      : null;
  });
  const data = read.value;
  const scenario = data?.scenarios.find((s) => s.scenarioId === choice) ?? data?.scenarios[0];
  const request = ProofAuthSelection.safeParse({
    sessionId,
    projectId,
    origin,
    bindingId: data?.tree.bindingId,
    copyGeneration: data?.tree.copyGeneration,
    scenarioId: scenario?.scenarioId,
    scenarioRevision: scenario?.revision,
    signedInText: fields.signedInText,
    cookies: names(fields.cookies),
    localStorage: names(fields.localStorage),
    indexedDB: names(fields.indexedDB),
  });
  const saving = status === 'saving';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="w-[min(95vw,480px)]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (saving || !request.success || status === 'saved') return;
            setStatus('saving');
            void save(tabId, request.data, epoch).then(
              () => setStatus('saved'),
              () => setStatus('failed'),
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('saveProofLogin')}</DialogTitle>
            <DialogDescription>{t('proofLoginHelp', { origin })}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3">
            {status === 'saved' ? (
              <p role="status">{t('proofLoginSaved')}</p>
            ) : data && scenario ? (
              <>
                <label className="flex flex-col gap-1 text-caption">
                  {t('proofScenario')}
                  <Select
                    label={t('proofScenario')}
                    value={scenario.scenarioId}
                    options={data.scenarios.map((item) => ({
                      value: item.scenarioId,
                      label: item.name,
                    }))}
                    onValueChange={setChoice}
                    disabled={saving}
                  />
                  <span className="break-all text-muted-foreground">
                    {scenario.serviceCommandId} · {scenario.route.split(/[?#]/)[0]}
                  </span>
                </label>
                {(['signedInText', 'cookies', 'localStorage', 'indexedDB'] as const).map((key) => (
                  <label key={key} className="flex flex-col gap-1 text-caption">
                    {t(`proofFields.${key}`)}
                    <Input
                      name={key}
                      value={fields[key]}
                      maxLength={key === 'signedInText' ? 128 : 1936}
                      onChange={(event) =>
                        setFields({ ...fields, [key]: event.currentTarget.value })
                      }
                      disabled={saving}
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                ))}
                <p className="m-0 text-caption text-muted-foreground">{t('proofLoginWarning')}</p>
                {status === 'failed' ? (
                  <p role="alert" className="m-0 text-caption text-destructive">
                    {t('proofLoginFailed')}
                  </p>
                ) : null}
              </>
            ) : (
              <p role="status">
                {t(read.state === 'loading' ? 'proofLoginReading' : 'proofLoginMissing')}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="tertiary" disabled={saving} onClick={onClose}>
              {t(status === 'saved' ? 'proofDone' : 'cancel')}
            </Button>
            {data && status !== 'saved' ? (
              <Button
                type="submit"
                variant="primary"
                loading={saving}
                disabled={saving || !request.success}
              >
                {t('saveProofLogin')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
