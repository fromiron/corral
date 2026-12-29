import type { MeetingJudge, MeetingJudgeOption, MeetingView } from '@corral/contracts';
import { newestModels } from '@corral/core';
import { Button, ModelSelect, providerMark, Select } from '@corral/react/components';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useReading } from './reading.ts';

type Method = 'local' | MeetingJudge['kind'];
type Order = 'newest' | 'price';

const keyOf = (judge: MeetingJudge) =>
  judge.kind === 'chat' ? judge.profileId : `${judge.provider}/${judge.modelId}`;
const same = (a?: MeetingJudge, b?: MeetingJudge) =>
  !a || !b
    ? a === b
    : a.kind === b.kind &&
      a.provider === b.provider &&
      a.modelId === b.modelId &&
      keyOf(a) === keyOf(b);

export function useMeetingJudge(
  enabled: boolean,
  disabled: boolean,
  initial?: MeetingJudge,
  revision = '',
) {
  const { models, live } = useServices();
  const t = useTranslations('Meetings');
  const hint = useId();
  const [draft, setDraft] = useState<{ method: Method; selected: MeetingJudge | undefined }>();
  const method = draft?.method ?? initial?.kind ?? 'local';
  const selected = draft ? draft.selected : initial;
  const [retry, setRetry] = useState(0);
  const [order, setOrder] = useState<Order>('newest');
  const shown = enabled && live && !!models;
  const remote = shown && method !== 'local';
  const read = useReading('meeting-judges', `${String(remote)}:${retry}:${revision}`, () =>
    remote && models ? models.meetingJudges() : Promise.resolve([]),
  );
  const candidates = (read.value ?? []).filter((o) => o.judge.kind === method);
  const canCompare = method === 'chat' && candidates.length > 1 && candidates.some((o) => o.price);
  const choices = newestModels(candidates, ({ judge, name, releaseDate }) => ({
    id: judge.modelId,
    name,
    releaseDate,
  }));
  if (canCompare && order === 'price')
    choices.sort(
      (a, b) =>
        (a.price?.input ?? Infinity) - (b.price?.input ?? Infinity) ||
        (a.price?.output ?? Infinity) - (b.price?.output ?? Infinity),
    );
  const selectedOption = choices.find((o) => same(o.judge, selected));
  const ready = !remote || (read.state === 'ready' && !!selectedOption);
  const price = (option: MeetingJudgeOption) =>
    option.subscription
      ? t('judge.subscription')
      : option.price
        ? t('judge.price', {
            input: String(option.price.input),
            output: String(option.price.output),
          })
        : t('judge.unknown');
  const field = shown ? (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="pl-2.5 text-muted-foreground" aria-hidden>
        {t('judge.method')}
      </span>
      <Select<Method>
        label={t('judge.method')}
        value={method}
        describedBy={hint}
        disabled={disabled}
        className="w-full"
        options={[
          { value: 'local', label: t('judge.local') },
          { value: 'chat', label: t('judge.chat') },
          { value: 'classifier', label: t('judge.classifier') },
        ]}
        onValueChange={(next) => {
          setDraft({ method: next, selected: initial?.kind === next ? initial : undefined });
        }}
      />
      <p id={hint} className="pl-2.5 text-caption text-muted-foreground">
        {remote ? t('judge.remoteHint') : t('judge.localHint')}
      </p>
      {remote && read.state === 'loading' ? (
        <p role="status" className="pl-2.5 text-caption text-muted-foreground">
          {t('modelsLoading')}
        </p>
      ) : null}
      {remote && read.state === 'ready' && choices.length ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-[1_1_14rem]">
            <ModelSelect
              label={t('judge.model')}
              value={selectedOption ? keyOf(selectedOption.judge) : ''}
              placeholder={t(method === 'chat' ? 'judge.chooseChat' : 'judge.choose')}
              disabled={disabled}
              options={choices.map((option) => {
                const { judge, name, providerName } = option;
                const mark = providerMark(judge.provider);
                return {
                  id: keyOf(judge),
                  name,
                  ...(mark ? { mark } : {}),
                  markText: providerName,
                  source: { id: judge.provider, label: providerName },
                  sourceDetail: providerName,
                  description: price(option),
                  keywords: [providerName, judge.provider, judge.modelId, keyOf(judge)].join(' '),
                };
              })}
              onValueChange={(id) =>
                setDraft({ method, selected: choices.find((o) => keyOf(o.judge) === id)?.judge })
              }
            />
          </div>
          {canCompare ? (
            <Select<Order>
              label={t('judge.order')}
              value={order}
              disabled={disabled}
              options={[
                { value: 'newest', label: t('judge.newest') },
                { value: 'price', label: t('judge.lowestPrice') },
              ]}
              onValueChange={setOrder}
            />
          ) : null}
        </div>
      ) : null}
      {remote &&
      read.state !== 'loading' &&
      (read.state === 'failed' || !choices.length || (selected && !selectedOption)) ? (
        <div className="flex items-center gap-2 pl-2.5">
          <p role="alert" className="min-w-0 text-caption text-warning wrap-anywhere">
            {read.state === 'failed'
              ? t('judge.loadFailed')
              : selected
                ? t('judge.missing', { model: selected.modelId })
                : method === 'chat'
                  ? t('judge.noChat')
                  : t('judge.noClassifier')}
          </p>
          <Button
            type="button"
            size="compact"
            variant="tertiary"
            onClick={() => setRetry(retry + 1)}
          >
            {t('retry')}
          </Button>
        </div>
      ) : null}
    </div>
  ) : null;
  const judge = remote ? selected : undefined;
  const dirty = method !== (initial?.kind ?? 'local') || !same(judge, initial);
  return { field, ready, judge, dirty };
}

export function MeetingJudgeEditor({
  view,
  refresh,
}: {
  view: MeetingView;
  refresh: () => Promise<void>;
}) {
  const { meetings } = useServices();
  const t = useTranslations('Meetings');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { field, ready, judge, dirty } = useMeetingJudge(true, saving, view.config.judge);
  const save = async () => {
    if (!meetings.setJudge || !ready || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const result = await meetings.setJudge(view.sessionId, {
        expectedRevision: view.revision,
        judge: judge ?? null,
      });
      await refresh();
      setFailed(!result.ok);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="mt-4 flex flex-col gap-2">
      {field}
      {failed ? (
        <p role="alert" className="text-caption text-destructive">
          {t('judge.saveFailed')}
        </p>
      ) : null}
      {dirty ? (
        <Button
          className="self-end"
          type="button"
          size="compact"
          disabled={!ready || saving}
          onClick={() => void save()}
        >
          {t('judge.save')}
        </Button>
      ) : null}
    </div>
  );
}
