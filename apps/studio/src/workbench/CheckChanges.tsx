import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  FileChangeRow,
  Select,
} from '@corral/react/components';
import { ArrowRight } from '@corral/react/icons';
import { lazy, Suspense, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useReading } from './reading.ts';
import { type BundleCheck, checkTone } from './runResult.ts';
import { serverResult } from './workspaceReading.ts';

const FileDiff = lazy(() =>
  import('../pages/changes/ReviewPage.tsx').then(({ FileDiff }) => ({ default: FileDiff })),
);

type Props = {
  sessionId: string;
  runId: string;
  endTree: string;
  checks: BundleCheck[];
  onChecks: () => void;
};

export function CheckChanges(props: Props) {
  const [open, setOpen] = useState(false);
  const t = useTranslations('RunVerdict');
  return (
    <>
      <Button variant="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t('sinceCheck')}
      </Button>
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <Comparison
            {...props}
            onChecks={() => {
              setOpen(false);
              props.onChecks();
            }}
          />
        </Dialog>
      ) : null}
    </>
  );
}

function Comparison({ sessionId, runId, endTree, checks, onChecks }: Props) {
  const [selected, pick] = useState('');
  const [path, choose] = useState('');
  const [revision, refresh] = useState(0);
  const { workspaces } = useServices();
  const t = useTranslations('RunVerdict');
  const tr = useTranslations('RunResult');
  const tf = useTranslations('Files');
  const check = checks.find((c) => c.verificationId === selected) ?? checks[0]!;
  const id = check.verificationId;
  const scope = JSON.stringify([sessionId, runId, id, check.tree, endTree]);
  const read = useReading(scope, String(revision), async () => {
    const result = await serverResult(workspaces?.changesSinceCheck?.(sessionId, runId, id));
    return result.from === check.tree && result.to === endTree ? result.files : null;
  });
  const files = read.state === 'ready' ? read.value : null;
  const file = files?.find((f) => f.path === path) ?? files?.[0];
  const waiting = (
    <p role="status" className="text-body text-muted-foreground">
      {t('comparing')}
    </p>
  );
  return (
    <DialogContent size="xl" position="top" className="flex max-h-[82dvh] max-w-5xl flex-col">
      <DialogHeader>
        <DialogTitle>{t('compareCheck')}</DialogTitle>
        <DialogDescription>{t('recordedOnly')}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="grid min-w-0 gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-body">
            {checks.length > 1 ? (
              <Select
                label={t('chooseCheck')}
                value={id}
                options={checks.map((c) => ({ value: c.verificationId, label: c.name }))}
                onValueChange={(value) => {
                  pick(value);
                  choose('');
                }}
              />
            ) : (
              <span className="min-w-0 break-words">{check.name}</span>
            )}
            <span className="text-caption text-muted-foreground">
              {tr(`tone.${checkTone(check)}`)}
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-muted-foreground">
            <span>
              {t('checkedTree')} <code title={check.tree}>{check.tree.slice(0, 8)}</code>
            </span>
            <ArrowRight className="size-3.5" aria-hidden />
            <span>
              {t('endedTree')} <code title={endTree}>{endTree.slice(0, 8)}</code>
            </span>
          </div>
          {read.state === 'loading' ? (
            waiting
          ) : !files ? (
            <div className="flex flex-wrap items-center gap-2">
              <p role="alert" className="text-body text-destructive">
                {t('checkUnavailable')}
              </p>
              <Button variant="tertiary" onClick={() => refresh((v) => v + 1)}>
                {tf('retry')}
              </Button>
            </div>
          ) : !file ? (
            <p>{t('noPaths')}</p>
          ) : (
            <>
              <ul
                aria-label={tr('group.files')}
                className="m-0 grid max-h-36 min-w-0 list-none overflow-auto p-1"
              >
                {files.map((f) => (
                  <li key={f.path} className="min-w-0">
                    <FileChangeRow
                      file={f}
                      unmarked
                      selected={f.path === file.path}
                      onChoose={choose}
                    />
                  </li>
                ))}
              </ul>
              <Suspense fallback={waiting}>
                <FileDiff
                  loadKey={JSON.stringify([scope, file.path])}
                  path={file.path}
                  load={() =>
                    serverResult(workspaces?.fileSinceCheck?.(sessionId, runId, id, file.path))
                  }
                />
              </Suspense>
            </>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <Button variant="tertiary" onClick={onChecks}>
          {t('openChecks')}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
