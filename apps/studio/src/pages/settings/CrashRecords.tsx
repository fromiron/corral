import { Button } from '@corral/react/components';
import { type RefObject, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import type { DesktopDiagnosticsBridge } from '../../../../desktop/src/diagnostics-bridge.ts';
import { useReading } from '../../workbench/reading.ts';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { SettingsFormDialog } from './SettingsRow.tsx';

export function CrashRecords({ bridge }: { bridge: DesktopDiagnosticsBridge }) {
  const t = useTranslations('CrashRecords');
  const target = useSettingsRowTarget();
  const opener = useRef<HTMLButtonElement>(null);
  const [state, setState] = useState<'idle' | 'review' | 'saved'>('idle');
  return (
    <section {...target('crash-records')} className="settings-row" aria-labelledby="crash-records">
      <div>
        <h3 id="crash-records">{t('title')}</h3>
        <p>{t('description')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-muted-foreground" role="status">
          {state === 'saved' ? t('saved') : null}
        </span>
        <Button ref={opener} size="compact" variant="tertiary" onClick={() => setState('review')}>
          {t('preview')}
        </Button>
      </div>
      {state === 'review' ? <Preview bridge={bridge} opener={opener} close={setState} /> : null}
    </section>
  );
}

function Preview({
  bridge,
  opener,
  close,
}: {
  bridge: DesktopDiagnosticsBridge;
  opener: RefObject<HTMLButtonElement | null>;
  close: (state: 'idle' | 'saved') => void;
}) {
  const t = useTranslations('CrashRecords');
  const tf = useTranslations('Files');
  const format = useFormatter();
  const [attempt, reload] = useState(0);
  const [state, setState] = useState<'ready' | 'saving' | 'changed' | 'failed'>('ready');
  const read = useReading('crash-records', String(attempt), () => bridge.preview());
  const records = read.state === 'ready' ? read.value : null;
  const save = async () => {
    if (!records?.length || state === 'saving') return;
    setState('saving');
    try {
      const result = await bridge.export(records);
      if (result === 'saved') return close('saved');
      if (result === 'changed') {
        setState('changed');
        reload((n) => n + 1);
      } else setState('ready');
    } catch {
      setState('failed');
    }
  };
  return (
    <SettingsFormDialog
      title={t('title')}
      busy={state === 'saving'}
      dirty={false}
      error={read.state === 'failed' ? t('readError') : state === 'failed' ? t('saveError') : ''}
      cancelLabel={t('cancel')}
      submitLabel={t('save')}
      submitDisabled={!records?.length}
      returnFocus={opener}
      onClose={() => close('idle')}
      onSubmit={() => void save()}
    >
      {read.state === 'failed' ? (
        <Button variant="tertiary" type="button" onClick={() => reload((n) => n + 1)}>
          {tf('retry')}
        </Button>
      ) : null}
      <div role="status" className="text-caption text-muted-foreground">
        {state === 'changed' ? <p className="text-warning">{t('changed')}</p> : null}
        {read.state === 'loading'
          ? t('reading')
          : records
            ? records.length
              ? t('count', { count: records.length })
              : t('empty')
            : null}
      </div>
      {records?.length ? (
        <ol className="m-0 flex min-w-0 list-none flex-col divide-y divide-border p-0">
          {records.map(({ timestamp, process, version, reason, lastStep }) => (
            <li
              key={`${timestamp}:${process}:${reason}:${version}:${lastStep}`}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2"
            >
              <span>
                {t(process)} · {t(reason)}
              </span>
              <span className="text-caption text-muted-foreground tabular-nums">
                <time dateTime={timestamp} title={timestamp}>
                  {format.dateTime(new Date(timestamp), {
                    dateStyle: 'medium',
                    timeStyle: 'medium',
                  })}
                </time>{' '}
                · {version}
              </span>
              {lastStep ? (
                <span className="basis-full text-caption text-muted-foreground">
                  {t('lastStep', { step: t(lastStep) })}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </SettingsFormDialog>
  );
}
