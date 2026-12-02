import { type ArtifactVersionView, emptyProjection, type RunProjection } from '@corral/core';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { isHtmlDocument, RunResults, sandboxedSrcDoc } from '../src/components/RunResults.tsx';
import { RunOutput } from '../src/components/RunView.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { runResults } from '../src/run/results.ts';
import { sessionStore } from '../src/stories/fixtures.tsx';

// Results view.

function version(
  id: string,
  artifactId: string,
  no: number,
  extra: Partial<ArtifactVersionView> = {},
): ArtifactVersionView {
  return {
    artifactVersionId: id,
    artifactId,
    version: no,
    parentVersionId: null,
    name: artifactId,
    contract: 'draft',
    contentHash: `hash-${id}`,
    byteLength: 10,
    authorExecutionId: 'exec_1',
    modelCallId: null,
    contextSnapshotId: null,
    submitted: false,
    configRevision: 0,
    criteriaVersionId: null,
    inputArtifactVersionIds: [],
    ...extra,
  };
}

function projectionWith(
  artifacts: ArtifactVersionView[],
  patch: Partial<RunProjection> = {},
): RunProjection {
  return {
    ...emptyProjection('run_1'),
    artifacts: Object.fromEntries(artifacts.map((a) => [a.artifactVersionId, a])),
    ...patch,
  };
}

describe('runResults', () => {
  it('lists a repeated Output version once without merging distinct same-named results', () => {
    const projection = projectionWith(
      [
        version('one', 'notes-a', 1, { name: 'notes' }),
        version('two', 'notes-b', 1, { name: 'notes' }),
      ],
      { status: 'succeeded', output: { nodeId: 'out', artifactVersionIds: ['one', 'one', 'two'] } },
    );
    expect(runResults(projection).final.map((item) => item.artifactVersionId)).toEqual([
      'one',
      'two',
    ]);
  });

  it('lists every final output in Output order, not only the first', () => {
    const p = projectionWith(
      [version('v_a', 'report', 1), version('v_b', 'summary', 1), version('v_c', 'appendix', 1)],
      { status: 'succeeded', output: { nodeId: 'out', artifactVersionIds: ['v_b', 'v_a', 'v_c'] } },
    );
    const results = runResults(p);
    expect(results.kind).toBe('final');
    expect(results.final.map((r) => r.artifactVersionId)).toEqual(['v_b', 'v_a', 'v_c']);
    expect(results.intermediate).toEqual([]);
    expect(results.defaultId).toBe('v_b');
  });

  it('groups intermediate versions by artifact, newest group and version first', () => {
    const p = projectionWith(
      [
        version('n1', 'notes', 1),
        version('d1', 'draft', 1),
        version('r1', 'review', 1, { contract: 'review' }),
        version('d2', 'draft', 2, { parentVersionId: 'd1' }),
      ],
      { status: 'succeeded', output: { nodeId: 'out', artifactVersionIds: ['d2'] } },
    );
    const results = runResults(p);
    expect(results.final.map((r) => r.artifactVersionId)).toEqual(['d2']);
    // d2 is the final result, so the draft group keeps only v1. Groups are ordered by the
    // newest version they list: review@1 came after draft@1.
    expect(
      results.intermediate.map((g) => [g.artifactId, g.versions.map((v) => v.version)]),
    ).toEqual([
      ['review', [1]],
      ['draft', [1]],
      ['notes', [1]],
    ]);
  });

  it('keeps what a failed run made as a partial result', () => {
    const p = projectionWith([version('n1', 'notes', 1), version('d1', 'draft', 1)], {
      status: 'failed',
    });
    const results = runResults(p);
    expect(results.kind).toBe('partial');
    expect(results.final).toEqual([]);
    expect(results.intermediate.map((g) => g.artifactId)).toEqual(['draft', 'notes']);
    expect(results.defaultId).toBe('d1');
  });

  it('tells a run still working from one that ended with nothing', () => {
    expect(runResults(projectionWith([], { status: 'running' })).kind).toBe('pending');
    expect(runResults(projectionWith([], { status: 'cancelled' })).kind).toBe('none');
    expect(
      runResults(projectionWith([version('n1', 'notes', 1)], { status: 'running' })).kind,
    ).toBe('pending');
  });

  it('keeps every review of a version in recorded order, not only the last', () => {
    expect(runResults(twoReviews()).final[0]?.reviews).toEqual([
      {
        reviewVersionId: 'r1',
        verdict: 'revise',
        stale: false,
        reviewerExecutionId: 'exec_2',
        reviewerExecutionNumber: 2,
      },
      {
        reviewVersionId: 'r2',
        verdict: 'pass',
        stale: true,
        reviewerExecutionId: 'exec_3',
        reviewerExecutionNumber: 3,
      },
    ]);
    // The reviews are results too, and nothing reviewed them.
    expect(
      runResults(twoReviews()).intermediate.flatMap((g) => g.versions.map((v) => v.reviews)),
    ).toEqual([[], []]);
  });
});

function reviewOf(
  id: string,
  verdict: 'pass' | 'revise' | 'inconclusive',
  stale = false,
): RunProjection['reviews'][string] {
  return {
    stale,
    newCriteriaVersionId: null,
    reviewVersionId: id,
    targetVersionId: 'd1',
    criteriaVersionId: 'c1',
    verdict,
    issues: [],
  };
}

/** A final draft that a security reviewer sent back and a later, now stale, review passed. */
function twoReviews(reviews = { r1: reviewOf('r1', 'revise'), r2: reviewOf('r2', 'pass', true) }) {
  return projectionWith(
    [
      version('d1', 'draft', 1),
      version('r1', 'security', 1, { contract: 'review', authorExecutionId: 'exec_2' }),
      version('r2', 'style', 1, { contract: 'review', authorExecutionId: 'exec_3' }),
    ],
    {
      status: 'succeeded',
      executionOrder: ['exec_1', 'exec_2', 'exec_3'],
      output: { nodeId: 'out', artifactVersionIds: ['d1'] },
      reviews,
    },
  );
}

describe('HTML preview isolation ', () => {
  it('recognises whole HTML documents only', () => {
    expect(isHtmlDocument('<!DOCTYPE html><html></html>')).toBe(true);
    expect(isHtmlDocument('  <html lang="en">')).toBe(true);
    expect(isHtmlDocument('# Title\n<b>bold</b>')).toBe(false);
  });

  it('puts a no-script, no-network policy before the document', () => {
    const doc = sandboxedSrcDoc('<html><script>alert(1)</script></html>');
    const policy = /^<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(doc)?.[1];
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
    expect(doc.endsWith('<html><script>alert(1)</script></html>')).toBe(true);
  });
});

const wrap = (ui: React.ReactNode) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      {ui}
    </IntlProvider>,
  );

describe('RunResults view', () => {
  const texts = { v_a: '# Report\n\nalpha body', v_b: 'beta body', v_c: 'gamma body' };
  const finalThree = () =>
    sessionStore({
      runId: 'run_1',
      projection: projectionWith(
        [
          version('v_a', 'report', 1, { submitted: true }),
          version('v_b', 'summary', 1),
          version('v_c', 'appendix', 1),
        ],
        {
          status: 'succeeded',
          output: { nodeId: 'out', artifactVersionIds: ['v_a', 'v_b', 'v_c'] },
        },
      ),
      artifactTexts: texts,
    });

  it('shows each of three final outputs when chosen', async () => {
    const session = finalThree();
    const onSelect = vi.fn();
    const view = wrap(<RunResults session={session} selectedId={null} onSelect={onSelect} />);
    const list = screen.getByRole('navigation', { name: 'Results' });
    expect(within(list).getAllByRole('button')).toHaveLength(3);
    await waitFor(() => expect(screen.getByTestId('result-body')).toHaveTextContent('alpha body'));
    for (const [id, body] of [
      ['v_b', 'beta body'],
      ['v_c', 'gamma body'],
    ] as const) {
      view.rerender(
        <IntlProvider locale="en" messages={messages} timeZone="UTC">
          <RunResults session={session} selectedId={id} onSelect={onSelect} />
        </IntlProvider>,
      );
      await waitFor(() => expect(screen.getByTestId('result-body')).toHaveTextContent(body));
    }
    fireEvent.click(within(list).getByRole('button', { name: /appendix/ }));
    expect(onSelect).toHaveBeenCalledWith('v_c');
  });

  it('reports an unknown explicit result instead of showing the default result', () => {
    const onSelect = vi.fn();
    wrap(<RunResults session={finalThree()} selectedId="missing_result" onSelect={onSelect} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'missing_result is not a result of this run.',
    );
    expect(screen.queryByTestId('result-body')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /report v1/ }));
    expect(onSelect).toHaveBeenCalledWith('v_a');
  });

  it('separates run, review and submission without inventing file-work evidence', async () => {
    wrap(<RunResults session={finalThree()} selectedId="v_a" onSelect={vi.fn()} />);
    const states = screen.getByRole('list', { name: 'Result state' });
    expect(states).toHaveTextContent('Run: Completed');
    expect(states).toHaveTextContent('Review: none');
    expect(states).toHaveTextContent('Submitted');
    expect(states).not.toHaveTextContent('No file changes or checks in this run');
  });

  it('shows each review of a version, so a later pass does not hide a revise', () => {
    const session = sessionStore({
      runId: 'run_1',
      projection: twoReviews(),
      artifactTexts: { d1: 'draft body' },
    });
    wrap(<RunResults session={session} selectedId="d1" onSelect={vi.fn()} />);
    const list = screen.getByRole('navigation', { name: 'Results' });
    expect(within(list).getByRole('button', { name: /^draft v1/ })).toHaveTextContent(
      'Revise 1 · Pass 1',
    );
    const states = screen.getByRole('list', { name: 'Result state' });
    expect(
      within(states)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'Run: Completed',
      'Review: Revise · execution 2',
      'Review: Pass · execution 3 · stale',
      'Not submitted',
    ]);
  });

  it('keeps a single review to its verdict', () => {
    const session = sessionStore({
      runId: 'run_1',
      projection: twoReviews({ r1: reviewOf('r1', 'pass'), r2: reviewOf('r2', 'pass') }),
      artifactTexts: { d1: 'draft body' },
    });
    wrap(<RunResults session={session} selectedId="d1" onSelect={vi.fn()} />);
    const list = screen.getByRole('navigation', { name: 'Results' });
    expect(within(list).getByRole('button', { name: /^draft v1/ })).toHaveTextContent('Pass 2');
    cleanup();
    const one = projectionWith([version('d1', 'draft', 1)], {
      status: 'succeeded',
      output: { nodeId: 'out', artifactVersionIds: ['d1'] },
      reviews: { r1: reviewOf('r1', 'revise') },
    });
    wrap(
      <RunResults
        session={sessionStore({ runId: 'run_1', projection: one, artifactTexts: { d1: 'x' } })}
        selectedId="d1"
        onSelect={vi.fn()}
      />,
    );
    expect(
      within(screen.getByRole('navigation', { name: 'Results' })).getByRole('button', {
        name: /^draft v1/,
      }),
    ).toHaveTextContent(/^draft v1Revise$/);
    expect(screen.getByRole('list', { name: 'Result state' })).toHaveTextContent(
      /Review: Revise(?! ·)/,
    );
  });

  it('does not offer a failed run’s intermediate body as a current final result', () => {
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith([version('d1', 'draft', 1)], { status: 'failed' }),
      artifactTexts: { d1: 'half-written draft' },
    });
    wrap(<RunResults session={session} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('No current final result is available.');
    expect(screen.queryByText('half-written draft')).toBeNull();
    expect(screen.queryByTestId('result-body')).toBeNull();
  });

  it('opens a step result the run still keeps from its address, and never one it released', async () => {
    // A finished run keeps its final result and each step's last submission (here the one a
    // fork carried); its other versions are released.
    const projection = projectionWith(
      [
        version('step', 'notes', 1, { submitted: true }),
        version('gone', 'scratch', 1),
        version('fin', 'report', 1, { submitted: true }),
      ],
      {
        status: 'succeeded',
        output: { nodeId: 'out', artifactVersionIds: ['fin'] },
        forkedFrom: {
          runId: 'run_0',
          nodeId: 'notes_node',
          carried: [{ nodeId: 'notes_node', artifactVersionIds: ['step'] }],
        },
      },
    );
    const texts = { step: 'kept step body', gone: 'released body', fin: 'final body' };
    const session = sessionStore({ runId: 'run_1', projection, artifactTexts: texts });
    const view = wrap(<RunResults session={session} selectedId="step" onSelect={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByTestId('result-body')).toHaveTextContent('kept step body'),
    );
    expect(screen.getByRole('heading', { name: 'notes v1' })).toBeInTheDocument();
    // The list beside it keeps the run's final results and shows the opened step result as the
    // selected row, under its own group, so the reader always has a row chosen on screen.
    const list = screen.getByRole('navigation', { name: 'Results' });
    const finals = within(list).getByRole('region', { name: 'Final results' });
    expect(
      within(finals)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([expect.stringContaining('report v1')]);
    expect(within(finals).getByRole('button')).not.toHaveAttribute('aria-current');
    const between = within(list).getByRole('region', { name: 'Work in between' });
    const step = within(between).getByRole('button');
    expect(step).toHaveTextContent('notes v1');
    expect(step).toHaveAttribute('aria-current', 'true');
    // The released version is never offered as a row.
    expect(within(list).queryByText(/scratch/)).toBeNull();

    view.rerender(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunResults session={session} selectedId="gone" onSelect={vi.fn()} />
      </IntlProvider>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('This result could not be loaded.');
    expect(screen.queryByText('released body')).toBeNull();
    expect(screen.queryByTestId('result-body')).toBeNull();
  });

  it('shows the source and an isolated preview for an HTML document', async () => {
    const html = '<!doctype html><html><body><h1>Page</h1><script>alert(1)</script></body></html>';
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith([version('h1', 'page', 1)], {
        status: 'succeeded',
        output: { nodeId: 'out', artifactVersionIds: ['h1'] },
      }),
      artifactTexts: { h1: html },
    });
    wrap(<RunResults session={session} selectedId="h1" onSelect={vi.fn()} />);
    const frame = await screen.findByTitle('Preview of page v1');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'");
    fireEvent.click(screen.getByRole('tab', { name: 'Source' }));
    expect(screen.getByTestId('result-body').querySelector('pre')?.textContent).toBe(html);
    expect(document.querySelector('script')).toBeNull();
  });

  it('switches Document and Source with one compact tab list that arrow keys move along', async () => {
    wrap(<RunResults session={finalThree()} selectedId="v_a" onSelect={vi.fn()} />);
    const formats = screen.getByRole('tablist', { name: 'Show as' });
    expect(screen.queryByRole('radiogroup', { name: 'Show as' })).toBeNull();
    const document_ = within(formats).getByRole('tab', { name: 'Document' });
    expect(document_).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByTestId('result-body')).toHaveTextContent('alpha body'));
    document_.focus();
    fireEvent.keyDown(document_, { key: 'ArrowRight' });
    const source = within(formats).getByRole('tab', { name: 'Source' });
    await waitFor(() => expect(source).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getByTestId('result-body').querySelector('pre')?.textContent).toBe(texts.v_a);
  });

  it('leaves the run state to the run page it is embedded in, keeping review and submission', () => {
    wrap(<RunResults session={finalThree()} selectedId="v_a" onSelect={vi.fn()} embedded />);
    const states = screen.getByRole('list', { name: 'Result state' });
    expect(states).not.toHaveTextContent('Run:');
    expect(states).toHaveTextContent('Review: none');
    expect(states).toHaveTextContent('Submitted');
  });

  it('uses the server preview address when the runtime has one', async () => {
    const html = '<!doctype html><html><body>x</body></html>';
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith([version('h1', 'page', 1)], {
        status: 'succeeded',
        output: { nodeId: 'out', artifactVersionIds: ['h1'] },
      }),
      artifactTexts: { h1: html },
    });
    wrap(
      <RunResults
        session={session}
        selectedId="h1"
        onSelect={vi.fn()}
        previewUrl={(runId, id) => `/api/v1/runs/${runId}/artifact-versions/${id}/preview`}
      />,
    );
    const frame = await screen.findByTitle('Preview of page v1');
    expect(frame.getAttribute('src')).toBe('/api/v1/runs/run_1/artifact-versions/h1/preview');
    expect(frame.hasAttribute('srcdoc')).toBe(false);
    expect(frame.getAttribute('sandbox')).toBe('');
  });
});

describe('Output tab with several final results', () => {
  it('names every final result and offers the Results view', () => {
    const onOpenResults = vi.fn();
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith(
        [version('v_a', 'report', 1), version('v_b', 'summary', 1), version('v_c', 'appendix', 1)],
        {
          status: 'succeeded',
          output: { nodeId: 'out', artifactVersionIds: ['v_a', 'v_b', 'v_c'] },
        },
      ),
      outputText: 'alpha body',
    });
    wrap(<RunOutput session={session} heading={false} onOpenResults={onOpenResults} />);
    expect(screen.getByText('3 final results')).toBeInTheDocument();
    for (const name of ['report v1', 'summary v1', 'appendix v1']) {
      fireEvent.click(screen.getByRole('button', { name }));
    }
    expect(onOpenResults.mock.calls.map((c) => c[0])).toEqual(['v_a', 'v_b', 'v_c']);
  });
});

describe('Output before the run has one', () => {
  // The run's status badge already says it is still working, so the output area adds no
  // sentence of its own about when the output will appear, and no empty Output heading.
  it('shows nothing while a running run has no output', () => {
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith([], { status: 'running' }),
    });
    const view = wrap(<RunOutput session={session} />);
    expect(view.container.textContent).toBe('');
    expect(screen.queryByRole('heading', { name: messages.Run.output })).toBeNull();
  });

  it('keeps the heading and text once the output exists', () => {
    const session = sessionStore({
      runId: 'run_1',
      projection: projectionWith([version('v_a', 'report', 1)], {
        status: 'succeeded',
        output: { nodeId: 'out', artifactVersionIds: ['v_a'] },
      }),
      outputText: 'alpha body',
    });
    wrap(<RunOutput session={session} />);
    expect(screen.getByRole('heading', { name: messages.Run.output })).toBeInTheDocument();
    expect(screen.getByTestId('run-output')).toHaveTextContent('alpha body');
  });
});
