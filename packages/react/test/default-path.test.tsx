import {
  type EventPayload,
  type RunEvent,
  RunStateChanged,
  WorkflowBranchSelected,
  WorkflowDefaultSelected,
} from '@corral/contracts';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { DefaultPathLines, DefaultPathSummary } from '../src/components/DefaultPathLine.tsx';
import { describeEvent, RunReason } from '../src/components/RunText.tsx';
import en from '../src/messages/en.json' with { type: 'json' };
import ko from '../src/messages/ko.json' with { type: 'json' };
import { defaultPathSentence, defaultPaths } from '../src/run/default-path.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

type Recorded = EventPayload<'workflow.default_selected'>;

const CATALOGS = { en, ko } as const;
const options = (field: unknown): string[] => {
  const schema = field as { value?: string; options?: (string | unknown)[] };
  if (typeof schema.value === 'string') return [schema.value];
  return (schema.options ?? []).flatMap((option) =>
    typeof option === 'string' ? [option] : options(option),
  );
};
const RECORDED = [
  ...new Set(
    WorkflowDefaultSelected.shape.payload.options.flatMap((option) =>
      options(option.shape.reasonCode),
    ),
  ),
];
const RUN_ENDS = options(RunStateChanged.shape.payload.shape.reasonCode.options[0]);
const sentenceOf = (locale: keyof typeof CATALOGS, reasonCode: string) =>
  (CATALOGS[locale].Events.defaultPath as Record<string, string>)[
    defaultPathSentence(reasonCode)
  ] as string;

const recorded = (reasonCode: Recorded['reasonCode'], nodeId = 'review'): Recorded =>
  ({
    activationId: `activation_${reasonCode}_${nodeId}`,
    nodeId,
    iterationId: null,
    splitActivationId: null,
    armIndex: null,
    attemptNo: 1,
    controlRevision: 0,
    evidenceRefs: [],
    site: 'review',
    reasonCode,
    action: 'stop_branch',
  }) as unknown as Recorded;

const paths = (...records: Recorded[]) =>
  projectionWith({
    workflowDefaults: Object.fromEntries(
      records.map((record, index) => [`evt_${index + 1}`, record]),
    ),
  });

describe('a default path the flow took without asking', () => {
  it('covers every recorded reason, so the lists below are not empty by accident', () => {
    expect(RECORDED).toHaveLength(12);
    expect(RUN_ENDS).toContain('required_task_stopped');
  });

  it.each(RECORDED)('%s has a sentence in both languages', (reasonCode) => {
    expect(defaultPathSentence(reasonCode)).not.toBe('other');
    for (const locale of ['en', 'ko'] as const) {
      expect(sentenceOf(locale, reasonCode)).toBeTruthy();
      expect(sentenceOf(locale, reasonCode)).not.toContain(reasonCode);
    }
  });

  it('says a reason added later in words, never as its code', () => {
    expect(defaultPathSentence('some_reason_added_later')).toBe('other');
    expect(en.Events.defaultPath.other).toBeTruthy();
    expect(ko.Events.defaultPath.other).toBeTruthy();
  });

  it.each(RECORDED)('the event record of %s reads as that sentence', (reasonCode) => {
    const described = describeEvent(
      {
        type: 'workflow.default_selected',
        payload: recorded(reasonCode as Recorded['reasonCode']),
      } as RunEvent,
      () => '',
      (id) => id,
    );
    expect(described?.key).toBe(`defaultPath.${defaultPathSentence(reasonCode)}`);
  });

  it.each([
    ...RUN_ENDS.map((code) => ['en', code] as const),
    ...RUN_ENDS.map((code) => ['ko', code] as const),
    ['ko', 'required_child_cancelled'] as const,
  ])('a run that ended on it says why in words (%s, %s)', (locale, code) => {
    render(
      <IntlProvider locale={locale} messages={CATALOGS[locale]} timeZone="UTC">
        <p data-testid="reason">
          <RunReason code={code} nodeLabel={(id) => id} />
        </p>
      </IntlProvider>,
    );
    expect(screen.getByTestId('reason').textContent).toBe(sentenceOf(locale, code));
  });

  it.each(WorkflowBranchSelected.shape.payload.shape.reasonCode.options)(
    'the branch reason %s has words in both languages',
    (reasonCode) => {
      for (const catalog of Object.values(CATALOGS)) {
        const text = (catalog.RunFlow.reason as Record<string, string>)[reasonCode];
        expect(text).toBeTruthy();
        expect(text).not.toContain(reasonCode);
      }
    },
  );
});

describe('which default paths a run says, and where', () => {
  it('lists them in the order recorded, and counts a path repeated at the same step once', () => {
    const listed = defaultPaths(
      paths(
        recorded('join_applied', 'join'),
        recorded('review_recheck_once'),
        recorded('join_applied', 'join'),
      ),
    );
    expect(listed.ending).toBeNull();
    expect(listed.said.map((path) => [path.record.reasonCode, path.count, path.eventId])).toEqual([
      ['join_applied', 2, 'evt_3'],
      ['review_recheck_once', 1, 'evt_2'],
    ]);
  });

  it('leaves the path a failed run ended on to the run’s own reason', () => {
    const projection = {
      ...paths(recorded('review_recheck_once'), recorded('check_unverified', 'checks')),
      status: 'failed' as const,
      statusReason: 'check_unverified',
    };
    const listed = defaultPaths(projection);
    expect(listed.ending?.eventId).toBe('evt_2');
    expect(listed.said.map((path) => path.record.reasonCode)).toEqual(['review_recheck_once']);
  });

  it('a run that went on after the same kind of stop keeps it in the list', () => {
    const projection = {
      ...paths(recorded('check_unverified', 'checks')),
      status: 'succeeded' as const,
      statusReason: 'output_finalized',
    };
    expect(defaultPaths(projection).said).toHaveLength(1);
    expect(defaultPaths(projection).ending).toBeNull();
  });
});

describe('the line that says it', () => {
  const show = (locale: keyof typeof CATALOGS, records: Recorded[], open = false) => {
    const { said } = defaultPaths(paths(...records));
    return render(
      <IntlProvider locale={locale} messages={CATALOGS[locale]} timeZone="UTC">
        <DefaultPathSummary paths={said} open={open} controls="list" onToggle={() => {}} />
        <DefaultPathLines
          id="list"
          paths={said}
          nodeLabel={(id) => `Step ${id}`}
          action={(path) => <button type="button">{`open ${path.eventId}`}</button>}
        />
      </IntlProvider>,
    );
  };

  it.each(['en', 'ko'] as const)('one path: the line is its sentence (%s)', (locale) => {
    show(locale, [recorded('required_child_cancelled', 'helper')]);
    const line = screen.getByRole('button', { expanded: false });
    expect(line.textContent).toContain(CATALOGS[locale].DefaultPath.label);
    expect(line.textContent).toContain(sentenceOf(locale, 'required_child_cancelled'));
    expect(line.textContent).not.toContain('required_child_cancelled');
  });

  it('several paths: the line counts them and the list says each with its step', () => {
    show('en', [
      recorded('review_recheck_once', 'review'),
      recorded('required_child_cancelled', 'helper'),
    ]);
    const line = screen.getByRole('button', { expanded: false });
    expect(line.textContent).toContain('2');
    expect(line.textContent).not.toContain(sentenceOf('en', 'review_recheck_once'));
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('Step review');
    expect(items[0]?.textContent).toContain(sentenceOf('en', 'review_recheck_once'));
    expect(
      within(items[1] as HTMLElement).getByRole('button', { name: 'open evt_2' }),
    ).toBeTruthy();
  });

  it('a path repeated at one step says how many times', () => {
    show('en', [recorded('join_applied', 'join'), recorded('join_applied', 'join')]);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByRole('listitem').textContent).toContain('2 times');
  });

  it('the line is a toggle a keyboard can press', () => {
    let toggled = 0;
    const { said } = defaultPaths(paths(recorded('check_unverified')));
    render(
      <IntlProvider locale="en" messages={en} timeZone="UTC">
        <DefaultPathSummary paths={said} open controls="list" onToggle={() => toggled++} />
      </IntlProvider>,
    );
    const line = screen.getByRole('button', { expanded: true });
    expect(line.getAttribute('aria-controls')).toBe('list');
    fireEvent.click(line);
    expect(toggled).toBe(1);
  });
});
