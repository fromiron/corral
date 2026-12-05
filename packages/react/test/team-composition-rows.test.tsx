import { CorralDefinition, DEFAULT_ADVISOR_REVIEW, isWorkAgent } from '@corral/contracts';
import { TEAM_TEMPLATE_ROLES, type TeamTemplateId, teamTemplate } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { IntlProvider } from 'use-intl';
import { assert, describe, expect, it, vi } from 'vitest';
import researchTeam from '../../../examples/research-team.corral.json';
import messages from '../src/messages/en.json' with { type: 'json' };
import { outlineOrder } from '../src/team-editor/layout.ts';
import { TeamComposition } from '../src/team-editor/TeamComposition.tsx';

function template(id: TeamTemplateId, duty?: string) {
  return teamTemplate(id, 'example', {
    name: 'Example',
    brief: 'Prepare a report.\nInternal request details.',
    criteria: ['Reviewed', 'Readable'],
    roles: Object.fromEntries(
      Object.keys(TEAM_TEMPLATE_ROLES[id]).map((key) => [
        key,
        { name: key, duty: duty ?? `Work on ${key}.\nPrivate details.` },
      ]),
    ),
    labels: {
      loop: 'Review loop',
      decision: 'Verdict',
      verifyLoop: 'Verification loop',
      verifyDecision: 'Check',
      join: 'Gather',
      output: 'Report',
    },
  });
}

type Props = ComponentProps<typeof TeamComposition>;
function setup(definition: CorralDefinition, overrides: Partial<Props> = {}) {
  const props = {
    definition,
    hasWorkAgent: definition.nodes.some(isWorkAgent),
    order: outlineOrder(definition),
    selection: { nodes: [], edge: null },
    collapsed: new Set<string>(),
    sheetView: null,
    diagnostics: [],
    onNode: vi.fn(),
    onRequest: vi.fn(),
    onToggle: vi.fn(),
    onAdd: vi.fn(),
    onSharedOutrider: vi.fn(),
    onProblems: vi.fn(),
    onShowInGraph: vi.fn(),
    onEditFlow: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  } satisfies Props;
  const view = (p: Props) => (
    <IntlProvider locale="en" messages={messages}>
      <TeamComposition {...p} />
      <button type="button">After list</button>
    </IntlProvider>
  );
  const rendered = render(view(props));
  return {
    props,
    update: (patch: Partial<Props>) => rendered.rerender(view({ ...props, ...patch })),
  };
}
const nodeButtons = (root: ParentNode = document) => [
  ...root.querySelectorAll<HTMLButtonElement>('[data-composition-node]'),
];
const ids = (root?: ParentNode) => nodeButtons(root).map((b) => b.dataset.compositionNode);
function node(id: string) {
  const button = nodeButtons().find((b) => b.dataset.compositionNode === id);
  if (!button) throw new Error(`Missing composition row: ${id}`);
  return button;
}
function row(button: HTMLElement) {
  const item = button.closest('li');
  assert(item);
  return within(item);
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const editFlow = messages.TeamEditor.composition.editFlow;

describe('Team composition rows', () => {
  it('reads the request, rounds, seat duty, decisions and bound submitter without numbering steps', async () => {
    const d = template('feature');
    const worker = d.nodes.find((n) => n.id === 'implement');
    if (!worker || !isWorkAgent(worker)) throw new Error('Expected implementer');
    worker.stepInstruction = 'Write the report.\nKeep these details in settings.';
    const { props, update } = setup(d);
    expect(screen.getByRole('list', { name: 'Team composition' })).toBeVisible();
    expect(button(/^Request\b/)).toHaveAttribute('aria-pressed', 'true');
    expect(row(button(/^Request\b/)).getByText('Prepare a report.')).toBeVisible();
    expect(row(button(/^Request\b/)).getByText('2 completion criteria')).toBeVisible();
    expect(ids()).toEqual([
      'design',
      'review_loop',
      'implement',
      'verify',
      'review_decision',
      'output',
    ]);
    expect(node('design')).toHaveTextContent('Work on design.');
    expect(node('implement')).toHaveTextContent('Write the report.');
    expect(node('implement')).toHaveTextContent(/draft$/);
    expect(node('implement')).not.toHaveTextContent('Work on implement');
    expect(
      screen.queryByText(/Private details|Keep these details|Internal request details/),
    ).not.toBeInTheDocument();
    expect(node('review_loop')).toHaveTextContent('up to 2 rounds');
    expect(node('review_decision')).toHaveTextContent(/Review.*pass → Report.*revise → implement/i);
    expect(node('output')).toHaveAccessibleName('Final result draft · implement');
    expect(node('output')).toHaveTextContent(/draft · implement/);
    const add = button('Add agent');
    expect(
      node('review_decision').compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      add.compareDocumentPosition(node('output')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      node('output').compareDocumentPosition(button(/Add shared Outrider/)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText(/^\d+[.)]?$/)).not.toBeInTheDocument();
    await userEvent.click(button('Collapse Verification loop'));
    expect(props.onToggle).toHaveBeenCalledWith('review_loop');
    update({ collapsed: new Set(['review_loop']) });
    expect(ids()).toEqual(['design', 'review_loop', 'output']);
    expect(button('Expand Verification loop')).toHaveAttribute('aria-expanded', 'false');
  });

  it('summarizes a drafted role by its duty sentence but keeps the whole request line', () => {
    const duty = '브리프에 필요한 사실과 출처를 모아 노트로 정리한다.';
    const d = template('feature', duty);
    d.input.brief = 'Prepare a report. Include sources.\nInternal details.';
    setup(d);
    expect(within(node('design')).getByText(duty)).toBeVisible();
    expect(row(button(/^Request\b/)).getByText('Prepare a report. Include sources.')).toBeVisible();
  });

  it.each([
    ['Gather evidence\nKeep exact versions.', 'Gather evidence'],
    ['v1.2 notes. Next', 'v1.2 notes.'],
    ['Ready?\tThen submit.', 'Ready?'],
    ['Ship! More details.', 'Ship!'],
    ['整理する。 次へ', '整理する。'],
    ['完了？ 次へ', '完了？'],
    ['確認！ 次へ', '確認！'],
  ])('shows the first sentence of an unsplit seat’s prompt: %s', (prompt, expected) => {
    const d = linearCorral(['plan']);
    const [role] = d.roles;
    assert(role);
    role.prompt = prompt;
    setup(d);
    expect(within(node('plan')).getByText(expected)).toBeVisible();
  });

  it('summarizes a step instruction instead of its base prompt', () => {
    const d = template('feature');
    const worker = d.nodes.find((n) => n.id === 'implement');
    assert(worker && isWorkAgent(worker));
    worker.stepInstruction = 'Revise v1.2. Keep exact sources.';
    setup(d);
    expect(within(node('implement')).getByText('Revise v1.2.')).toBeVisible();
  });

  it('groups the parallel challenges but not the join; offers the new producer without relabelling the output', async () => {
    const d = template('adversarial-review');
    const source = d.nodes.find((n) => n.id === 'attack_b');
    assert(source);
    const offer = {
      source,
      apply: vi.fn(),
      dismiss: vi.fn(),
    };
    setup(d, { resultOffer: offer });
    const group = screen.getByRole('list', { name: 'In parallel' });
    expect(ids(group)).toEqual(['attack_a', 'attack_b']);
    expect(ids()).toEqual(['scope', 'attack_a', 'attack_b', 'gather', 'verdict', 'output']);
    expect(node('output')).toHaveTextContent('draft · verdict');
    expect(row(node('attack_b')).getAllByRole('button')).toHaveLength(2);
    await userEvent.click(
      row(node('attack_b')).getByRole('button', { name: 'Use this step’s result' }),
    );
    expect(offer.apply).toHaveBeenCalledOnce();
    expect(offer.dismiss).toHaveBeenCalledOnce();
  });

  it('keeps every called seat below its own caller and observers after shared advice', () => {
    const d = CorralDefinition.parse(researchTeam);
    d.nodes.push({
      id: 'advisor',
      type: 'agent',
      invocation: 'observer',
      label: 'Watcher',
      roleId: 'researcher',
      outputName: 'advice',
    });
    d.sharedOutrider = {
      modelProfile: 'model-a',
      principles: 'Review',
      targets: { kind: 'selected', nodeIds: ['write'] },
    };
    setup(d);
    expect(ids()).toEqual([
      'research',
      'helper',
      'review_loop',
      'write',
      'respond',
      'helper',
      'review',
      'review_decision',
      'approval',
      'output',
      'advisor',
    ]);
    expect(nodeButtons().filter((b) => b.dataset.compositionNode === 'helper')).toHaveLength(2);
    expect(screen.getAllByText('Called when needed')).toHaveLength(3);
    expect(node('output')).toHaveTextContent('draft · 작성');
    expect(button(/Shared Outrider · 1 worker/)).toBeVisible();
  });

  it('reads the review beside only its result, the loop ending and the shared advice modes', () => {
    const d = template('feature');
    const out = d.nodes.find((n) => n.type === 'output');
    assert(out);
    out.inputBindings.push({ kind: 'task_output', name: 'notes', sourceNodeId: 'design' });
    out.requiredReviews = [
      {
        bindingName: 'draft',
        sourceNodeId: 'implement',
        loopNodeId: 'review_loop',
        reviewerNodeId: 'verify',
        decisionNodeId: 'review_decision',
      },
    ];
    d.sharedOutrider = {
      modelProfile: 'model-a',
      principles: 'Review',
      targets: { kind: 'all' },
      artifactReview: true,
      observation: { targets: { kind: 'all' }, review: { ...DEFAULT_ADVISOR_REVIEW, interval: 3 } },
    };
    setup(d);
    expect(node('output')).toHaveAccessibleName(
      'Final result draft · implement · Submit after review passes · notes · design',
    );
    expect(node('review_loop')).toHaveAccessibleName(
      / up to 2 rounds · No final submission if it does not pass$/,
    );
    expect(button(/Shared Outrider · Entire team/)).toHaveTextContent(
      /Output review · Observes every 3 model requests/,
    );
  });

  it('does not repeat Final result before an output already named Final result', () => {
    const d = template('adversarial-review');
    const output = d.nodes.find((n) => n.type === 'output');
    assert(output);
    output.label = 'Final result';
    d.nodes.push({ ...output, id: 'second', label: 'Final result 2', inputBindings: [] });
    setup(d);
    expect(node('output')).toHaveAccessibleName(/^Final result draft/);
    expect(node('second')).toHaveAccessibleName(/^Final result 2 /);
  });

  it('shows named outputs individually, including unconnected outputs, and links a disconnected seat to the graph', async () => {
    const d = template('adversarial-review');
    const output = d.nodes.find((n) => n.type === 'output');
    assert(output);
    output.label = 'Output';
    output.inputBindings.push({
      kind: 'task_output',
      name: 'findings',
      sourceNodeId: 'attack_a',
    });
    // Disconnected output with *stored* bindings: it cannot receive those results.
    d.nodes.push({ ...output, id: 'unused', label: 'Appendix' });
    d.nodes.push({
      type: 'team',
      id: 'library',
      label: 'Library team',
      source: { kind: 'reference', corralId: 'lib', definitionRevision: 7 },
    });
    const { props } = setup(d);
    const disconnected = screen.getByRole('list', { name: 'Not connected' });
    expect(ids(disconnected)).toEqual(['library']);
    expect(
      button('Add agent').compareDocumentPosition(disconnected) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(node('library')).toHaveTextContent('v7');
    expect(row(node('library')).queryByRole('button', { name: /Collapse|Expand/ })).toBeNull();
    await userEvent.click(within(disconnected).getByRole('button', { name: 'Show in flow graph' }));
    expect(props.onShowInGraph).toHaveBeenCalledWith('library');
    expect(node('output')).toHaveAccessibleName(/^Final result · Output /);
    expect(node('unused')).toHaveAccessibleName(/^Final result · Appendix /);
    expect(node('output')).toHaveTextContent('draft · verdict');
    expect(node('output')).toHaveTextContent('findings · attack_a');
    expect(node('unused')).toHaveTextContent('Choose a result');
    expect(node('unused')).not.toHaveTextContent('verdict');
  });

  it('shows one localized issue per seat, errors before warnings, and opens the correction and problem list', async () => {
    const { props } = setup(template('adversarial-review'), {
      diagnostics: [
        {
          code: 'REVIEW_WITHOUT_CRITERIA',
          severity: 'warning',
          nodeId: 'scope',
          message: 'fallback warning',
        },
        { code: 'DEAD_END', severity: 'error', nodeId: 'scope', message: 'fallback error' },
      ],
    });
    const step = row(node('scope'));
    expect(
      button('2 problems').compareDocumentPosition(button(/^Request\b/)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(node('scope')).toHaveAccessibleDescription(/Error: This step has no next step/);
    expect(step.getByText('This step has no next step.')).toBeVisible();
    expect(step.queryByText(/scope does not get the criteria/)).not.toBeInTheDocument();
    await userEvent.click(step.getByRole('button', { name: 'Show in flow graph' }));
    expect(props.onShowInGraph).toHaveBeenCalledWith('scope');
    await userEvent.click(button('2 problems'));
    expect(props.onProblems).toHaveBeenCalledOnce();
  });

  it('moves one tabstop without selecting, reaches row actions, and ignores IME Enter and Delete', async () => {
    const user = userEvent.setup();
    const { props, update } = setup(template('feature'));
    await user.tab();
    expect(button(/^Request\b/)).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(node('design')).toHaveFocus();
    expect(props.onNode).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(node('design'), { key: 'Enter', isComposing: true })).toBe(false);
    expect(props.onNode).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(props.onNode).toHaveBeenCalledWith('design');
    update({ selection: { nodes: ['design'], edge: null } });
    fireEvent.keyDown(node('design'), { key: 'Delete', keyCode: 229 });
    expect(props.onDelete).not.toHaveBeenCalled();
    await user.keyboard('{Delete}');
    expect(props.onDelete).toHaveBeenCalledWith(['design']);
    // The fold control leads its row, as in the flow graph's outline.
    await user.keyboard('{ArrowDown}{ArrowLeft}');
    expect(button('Collapse Verification loop')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(props.onToggle).toHaveBeenCalledWith('review_loop');
    expect(
      screen
        .getAllByRole('button')
        .filter((b) => b.tabIndex === 0 && b.textContent !== 'After list'),
    ).toHaveLength(1);
    await user.tab();
    expect(button('After list')).toHaveFocus();
  });

  it('ends the list head with Edit flow after the problem count, within reach of the arrows while the count waits', async () => {
    const user = userEvent.setup();
    const { props, update } = setup(template('feature'));
    const count = button('No problems');
    const edit = button(editFlow);
    expect(count.compareDocumentPosition(edit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      edit.compareDocumentPosition(button(/^Request\b/)) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.tab();
    await user.keyboard('{ArrowUp}');
    expect(count).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(edit).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(props.onEditFlow).toHaveBeenCalledOnce();
    await user.keyboard('{ArrowDown}');
    expect(button(/^Request\b/)).toHaveFocus();
    update({ validationStatus: 'Checking referenced teams' });
    expect(button('Checking referenced teams')).toBeDisabled();
    await user.keyboard('{ArrowUp}');
    expect(edit).toHaveFocus();
    expect(props.onNode).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'makes adding the first agent the empty state action, including an output-only draft (%s)',
    async (keepOutput) => {
      const base = template('adversarial-review');
      const d = {
        ...base,
        nodes: keepOutput ? base.nodes.filter((n) => n.type === 'output') : [],
        entryNodeId: '',
        controlEdges: [],
      };
      const { props } = setup(d);
      expect(button(/^Request\b/)).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('button', { name: editFlow })).toBeNull();
      const add = button('Add agent');
      expect(add.closest('[data-slot="empty-state"]')).not.toBeNull();
      await userEvent.click(add);
      expect(props.onAdd).toHaveBeenCalledOnce();
    },
  );
});
