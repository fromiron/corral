import { type AgentRole, CorralDefinition } from '@corral/contracts';
import { definitionHash, roleFromPreset } from '@corral/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { StudioStoresProvider } from '../src/context.tsx';
import {
  type EditorDraft,
  emptyDraft,
  exportDefinition,
  importDefinition,
  updateNode,
} from '../src/editor/model.ts';
import { createEditorStore } from '../src/editor/store.ts';
import messages from '../src/messages/en.json' with { type: 'json' };
import koMessages from '../src/messages/ko.json' with { type: 'json' };
import { sessionStore } from '../src/stories/fixtures.tsx';
import {
  addAgent,
  applyPattern,
  connectPorts,
  type EditResult,
  patchNode,
  placeStep,
  type TeamReference,
  watchAgent,
  wrapIn,
} from '../src/team-editor/commands.ts';
import { TeamEditor } from '../src/team-editor/TeamEditor.tsx';

// The team editor's own behaviour (docs/specs/features/canvas.md), through its controls.

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});
afterAll(() => vi.restoreAllMocks());

function ok(result: EditResult): { draft: EditorDraft; nodeId: string } {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return { draft: result.draft, nodeId: result.nodeId ?? '' };
}
function chain(length: number): EditorDraft {
  let { draft, nodeId } = ok(placeStep(emptyDraft(), 'agent', { kind: 'empty' }));
  for (let i = 1; i < length; i++)
    ({ draft, nodeId } = ok(placeStep(draft, 'agent', { kind: 'after', nodeId })));
  return draft;
}
function renderEditor(
  draft: EditorDraft,
  profiles?: { profileId: string; label: string; available: boolean }[],
  imageProfiles?: { profileId: string; label: string }[] | null,
) {
  const editor = createEditorStore(draft);
  render(
    <IntlProvider locale="en" messages={messages}>
      <StudioStoresProvider editor={editor} session={sessionStore()}>
        <TeamEditor
          editor={editor}
          {...(profiles ? { profiles } : {})}
          {...(imageProfiles !== undefined ? { imageProfiles } : {})}
        />
      </StudioStoresProvider>
    </IntlProvider>,
  );
  return editor;
}
const canvasNode = (id: string) =>
  document.querySelector(`[data-team-canvas] [data-node="${id}"]`) as HTMLElement;
const choose = async (combobox: string | RegExp, option: string | RegExp) => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: combobox }));
  // The list renders a moment after the click under load.
  await user.click(await screen.findByRole('option', { name: option }));
};
const writing = {
  role: roleFromPreset('writer', 'writer', messages.TeamTemplates.presets.writer.name),
  stepInstruction: messages.TeamTemplates.presets.writer.duty,
  origin: { kind: 'preset' as const, presetId: 'writer' },
};
async function chooseWriting() {
  await userEvent.click(
    await within(screen.getByRole('dialog')).findByRole('button', { name: 'Writing' }),
  );
}
async function replacementAction(sheet: HTMLElement, catalog = messages) {
  await userEvent.click(within(sheet).getByRole('button', { name: catalog.Inspector.seatActions }));
  return screen.findByRole('menuitem', { name: catalog.Inspector.replaceAgent });
}

describe('team editor', () => {
  it('shows the first task sentence, not the base instructions, on a graph card', () => {
    const { draft, nodeId } = ok(
      addAgent(
        emptyDraft(),
        { ...writing, stepInstruction: 'Edit the story. Keep it short.' },
        { kind: 'empty' },
      ),
    );
    renderEditor(draft);
    expect(canvasNode(nodeId)).toHaveTextContent('Edit the story.');
    expect(canvasNode(nodeId)).not.toHaveTextContent('Keep it short.');
    expect(canvasNode(nodeId)).not.toHaveTextContent(writing.role.prompt);
  });

  it('configures and removes a required review for the shown output and producer in one edit', async () => {
    const definition = chain(1);
    const output = ok(placeStep(definition, 'output', { kind: 'after', nodeId: 'agent_1' }));
    output.draft.definition.sharedOutrider = {
      modelProfile: 'critic',
      principles: 'Check the evidence.',
      targets: { kind: 'all' },
    };
    const editor = renderEditor(output.draft);
    const user = userEvent.setup();
    await user.click(canvasNode(output.nodeId));
    const toggle = screen.getByRole('switch', { name: /submit after review passes/i });
    expect(toggle).toHaveAccessibleDescription(/Agent 1/);
    toggle.focus();
    await user.keyboard(' ');
    expect(screen.getByRole('switch', { name: /submit after review passes/i })).toBeChecked();
    expect(editor.getState().past).toEqual([output.draft]);
    await user.keyboard(' ');
    expect(editor.getState().draft.definition.nodes.map((n) => n.id)).toEqual(
      output.draft.definition.nodes.map((n) => n.id),
    );
  });

  it('keeps artifact review off until requested and saves, reopens and undoes the exact setting', async () => {
    const editor = renderEditor(chain(2));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add shared Advisor' }));
    const toggle = screen.getByRole('switch', { name: 'Artifact review' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    toggle.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(screen.getByText('On request')).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const enabled = editor.getState().draft;
    expect(enabled.definition.sharedOutrider?.artifactReview).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Advisor · Entire team' }));
    const persisted = screen.getByRole('switch', { name: 'Artifact review' });
    expect(persisted).toHaveAttribute('aria-checked', 'true');
    persisted.focus();
    await user.keyboard(' ');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(editor.getState().draft.definition.sharedOutrider).toEqual({
      modelProfile: enabled.definition.sharedOutrider?.modelProfile,
      principles: enabled.definition.sharedOutrider?.principles,
      targets: { kind: 'all' },
    });
    act(() => editor.getState().undo());
    expect(editor.getState().draft).toBe(enabled);
  });

  it('only checks the selected duplicate result and distinguishes both switches to a keyboard user', async () => {
    const after = ok(placeStep(chain(1), 'output', { kind: 'after', nodeId: 'agent_1' }));
    const binding = { kind: 'task_output', name: 'final', sourceNodeId: 'agent_1' };
    const draft = patchNode(after.draft, after.nodeId, {
      inputBindings: [{ ...binding }, { ...binding }],
    });
    draft.definition.sharedOutrider = {
      modelProfile: 'critic',
      principles: 'Check the evidence.',
      targets: { kind: 'all' },
    };
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(canvasNode(after.nodeId));
    const switches = () => screen.getAllByRole('switch', { name: /submit after review passes/i });
    expect(switches()[0]).toHaveAccessibleDescription(/Output input 1/);
    expect(switches()[1]).toHaveAccessibleDescription(/Output input 2/);
    switches()[1]!.focus();
    await user.keyboard(' ');
    expect(switches()[0]).not.toBeChecked();
    expect(switches()[1]).toBeChecked();
    expect(editor.getState().past).toEqual([draft]);
    await user.keyboard(' ');
    expect(switches()[1]).not.toBeChecked();
  });

  it('previews placement on a fan-out, cancels without history, then applies those exact transition edges once', async () => {
    const base = chain(3);
    const branch = base.definition.controlEdges[1];
    if (!branch) throw new Error('fixture needs two connections');
    const draft = {
      ...base,
      definition: {
        ...base.definition,
        controlEdges: [
          ...base.definition.controlEdges.slice(0, 1),
          { ...branch, source: 'agent_1' },
        ],
      },
    };
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(canvasNode('agent_1'));
    const palette = screen.getByRole('toolbar', { name: 'Steps' });
    expect(within(palette).getByText('Add after Agent 1')).toBeVisible();
    const add = within(palette).getByRole('button', { name: 'Add Agent' });
    await user.click(add);
    await chooseWriting();
    const dialog = screen.getByRole('dialog', { name: 'Preview connections' });
    await waitFor(() => expect(within(dialog).getByText(/Writing.*Agent 3/)).toBeVisible());
    await waitFor(() => expect(within(dialog).getByText(/Writing.*Agent 2/)).toBeVisible());
    expect(editor.getState().draft).toBe(draft);
    await user.keyboard('{Escape}');
    expect(editor.getState().canUndo).toBe(false);
    await user.click(add);
    await chooseWriting();
    await user.click(
      within(screen.getByRole('dialog', { name: 'Preview connections' })).getByRole('button', {
        name: 'Apply',
      }),
    );
    expect(editor.getState().draft).toEqual(
      ok(addAgent(draft, writing, { kind: 'after', nodeId: 'agent_1' })).draft,
    );
    act(() => editor.getState().undo());
    expect(editor.getState().draft).toBe(draft);
  });

  it('selects the intended incoming connection or explicitly adds an unconnected step at an Output', async () => {
    const connected = ok(placeStep(chain(2), 'output', { kind: 'after', nodeId: 'agent_2' })).draft;
    const draft = {
      ...connected,
      definition: {
        ...connected.definition,
        controlEdges: [
          ...connected.definition.controlEdges,
          {
            id: 'extra',
            source: 'agent_1',
            sourcePort: 'error' as const,
            target: 'output_1',
            targetPort: 'in' as const,
          },
        ],
      },
    };
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    const add = within(screen.getByRole('toolbar', { name: 'Steps' })).getByRole('button', {
      name: 'Add Agent',
    });
    await user.click(canvasNode('output_1'));
    await user.click(add);
    await chooseWriting();
    let dialog = screen.getByRole('dialog', { name: 'Choose where to add the step' });
    expect(editor.getState().canUndo).toBe(false);
    await user.click(
      within(dialog).getByRole('button', { name: /Agent 1.*[Ee]rror.*Final result/ }),
    );
    expect(editor.getState().draft).toEqual(
      ok(addAgent(draft, writing, { kind: 'edge', edgeId: 'extra' })).draft,
    );
    act(() => editor.getState().undo());
    await user.click(canvasNode('output_1'));
    await user.click(add);
    await chooseWriting();
    dialog = screen.getByRole('dialog', { name: 'Choose where to add the step' });
    await user.click(within(dialog).getByRole('button', { name: 'Add without connecting' }));
    expect(editor.getState().draft).toEqual(ok(addAgent(draft, writing, { kind: 'empty' })).draft);
  });

  it('previews placement that would disconnect a successor and a Loop boundary move from the keyboard', async () => {
    const draft = ok(placeStep(chain(2), 'loop', { kind: 'empty' })).draft;
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    const selected = draft.definition.controlEdges[0];
    if (!selected) throw new Error('fixture needs a connection');
    const edge = document.querySelector(`[data-edge="${selected.id}"] path`);
    if (!edge) throw new Error('missing selectable edge');
    await act(async () => fireEvent.click(edge));
    const palette = screen.getByRole('toolbar', { name: 'Steps' });
    expect(within(palette).getByText('Add between Agent 1 and Agent 2')).toBeVisible();
    await user.click(within(palette).getByRole('button', { name: 'Add Output' }));
    let dialog = screen.getByRole('dialog', { name: 'Preview connections' });
    await waitFor(() =>
      expect(within(dialog).getByText('Agent 1 · out → Agent 2 · in')).toBeVisible(),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await user.click(canvasNode('agent_2'));
    await user.keyboard('{Control>}k{/Control}');
    await user.click(screen.getByRole('option', { name: /Move into Loop/ }));
    dialog = screen.getByRole('dialog', { name: 'Preview connections' });
    await waitFor(() =>
      expect(within(dialog).getByText('Agent 1 · out → Agent 2 · in')).toBeVisible(),
    );
    await user.click(
      within(dialog).getByRole('button', { name: 'Preview wrapping in a new Loop' }),
    );
    expect(editor.getState().canUndo).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(editor.getState().draft).toEqual(ok(wrapIn(draft, ['agent_2'], 'loop')).draft);
  });

  it('offers only a separate step for an Output with no incoming connection', async () => {
    const output = ok(placeStep(emptyDraft(), 'output', { kind: 'empty' }));
    const editor = renderEditor(output.draft);
    const user = userEvent.setup();
    await user.click(canvasNode(output.nodeId));
    await user.click(screen.getByRole('button', { name: 'Find a step' }));
    await user.click(await screen.findByRole('option', { name: /Add Agent/ }));
    await chooseWriting();
    const dialog = screen.getByRole('dialog', { name: 'Choose where to add the step' });
    expect(within(dialog).queryByText('Insert before Output')).toBeNull();
    await waitFor(() =>
      expect(within(dialog).getByText('This Output has no incoming connection.')).toBeVisible(),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(editor.getState().draft).toBe(output.draft);
    expect(editor.getState().canUndo).toBe(false);
  });

  it('previews only the affected decision port and leaves the other branch intact', async () => {
    const rule = ok(placeStep(chain(3), 'rule', { kind: 'empty' }));
    const edges = [
      {
        id: 'first',
        source: rule.nodeId,
        sourcePort: 'yes',
        target: 'agent_1',
        targetPort: 'in' as const,
      },
      {
        id: 'second',
        source: rule.nodeId,
        sourcePort: 'yes',
        target: 'agent_2',
        targetPort: 'in' as const,
      },
      {
        id: 'kept',
        source: rule.nodeId,
        sourcePort: 'no',
        target: 'agent_3',
        targetPort: 'in' as const,
      },
    ];
    const draft = { ...rule.draft, definition: { ...rule.draft.definition, controlEdges: edges } };
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(canvasNode(rule.nodeId));
    await user.click(screen.getByRole('button', { name: 'Add Agent' }));
    await chooseWriting();
    const dialog = screen.getByRole('dialog', { name: 'Preview connections' });
    expect(within(dialog).queryByText(/Agent 3/)).toBeNull();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(5);
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(editor.getState().draft.definition.controlEdges).toContain(edges[2]);
    expect(editor.getState().draft).toEqual(
      ok(addAgent(draft, writing, { kind: 'after', nodeId: rule.nodeId })).draft,
    );
  });

  it.each([
    ['en', messages],
    ['ko', koMessages],
  ] as const)(
    'names new decision and Advisor cards for the chosen kind in %s',
    async (locale, catalog) => {
      const draft = patchNode(chain(1), 'agent_1', { label: 'Existing custom name' });
      const editor = createEditorStore(draft);
      render(
        <IntlProvider locale={locale} messages={catalog}>
          <StudioStoresProvider editor={editor} session={sessionStore()}>
            <TeamEditor editor={editor} />
          </StudioStoresProvider>
        </IntlProvider>,
      );
      for (const kind of ['approval', 'rule', 'review', 'observer'] as const) {
        const title = catalog.TeamEditor.kinds[kind];
        await userEvent.click(
          screen.getByRole('button', { name: catalog.TeamEditor.addKind.replace('{kind}', title) }),
        );
        expect(editor.getState().draft.definition.nodes.at(-1)?.label).toEqual(title);
      }
      expect(editor.getState().draft.definition.roles.at(-1)?.name).toBe(
        catalog.TeamEditor.kinds.observer,
      );
      expect(editor.getState().draft.definition.nodes[0]?.label).toBe('Existing custom name');
    },
  );

  it('puts connections and the task before materials and advanced settings, and watches before advisor permissions', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(2), 'observer', { kind: 'after', nodeId: 'agent_1' }),
    );
    renderEditor(draft);
    const user = userEvent.setup();
    const precedes = (first: Element, second: Element) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    await user.click(canvasNode('agent_1'));
    const sheet = within(
      screen.getByRole('complementary', { name: messages.TeamEditor.inspector }),
    );
    const connections = sheet.getByRole('region', { name: messages.TeamEditor.connections });
    const task = sheet.getByRole('textbox', { name: messages.Inspector.task });
    const inputs = sheet.getByRole('group', { name: messages.Inspector.receives });
    const advanced = sheet.getByRole('button', { name: messages.Inspector.advanced });
    expect(precedes(connections, task)).toBe(true);
    expect(precedes(task, inputs)).toBe(true);
    expect(precedes(inputs, advanced)).toBe(true);
    await user.click(advanced);
    expect(precedes(advanced, sheet.getByRole('group', { name: messages.Inspector.calls }))).toBe(
      true,
    );
    await user.click(canvasNode(nodeId));
    const watches = sheet.getByRole('group', { name: messages.Inspector.watches });
    expect(precedes(watches, sheet.getByText(messages.Inspector.readTools))).toBe(true);
  });

  it('connects by card or keyboard, explains rejected destinations and cancels without history', async () => {
    const draft = ok(placeStep(chain(1), 'agent', { kind: 'empty' })).draft;
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(canvasNode('agent_1'));
    const start = () => user.click(screen.getByRole('button', { name: 'Connect next step' }));
    await start();
    await user.click(canvasNode('agent_1'));
    expect(screen.getByText(messages.TeamEditor.rejected.selfConnection)).toBeVisible();
    await user.keyboard('{Escape}');
    expect(editor.getState().canUndo).toBe(false);
    expect(canvasNode('agent_1')).toHaveFocus();
    await start();
    const target = screen.getByRole('button', { name: /Connect to Agent 2/ });
    target.focus();
    await user.keyboard('{Enter}');
    expect(editor.getState().draft.definition.controlEdges).toMatchObject([
      { source: 'agent_1', target: 'agent_2' },
    ]);
    expect(screen.queryByRole('button', { name: /Connect to Agent 2/ })).toBeNull();
    expect(editor.getState().past).toEqual([draft]);
  });

  it('reads an authored router route by its port on the card and in the selected connection', async () => {
    const router = ok(placeStep(emptyDraft(), 'router', { kind: 'empty' }));
    const draft = ok(
      placeStep(router.draft, 'agent', { kind: 'after', nodeId: router.nodeId }),
    ).draft;
    const edge = draft.definition.controlEdges.find((e) => e.source === router.nodeId);
    if (!edge) throw new Error('Expected the router’s first route');
    renderEditor(draft);
    const line = document.querySelector(`[data-edge="${edge.id}"]`);
    if (!line) throw new Error('Missing route on canvas');
    // features/canvas.md, 자동 배치: a decision's branch names are written once, on its card.
    expect(within(canvasNode(router.nodeId)).getByText('A')).toBeInTheDocument();
    expect(within(line as HTMLElement).queryByText('A')).toBeNull();
    await userEvent.click(canvasNode(router.nodeId));
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit connection from Router to Agent 1' }),
    );
    expect(screen.getByText(/· A$/)).toBeInTheDocument();
  });

  it('shows where to fix a required Join after a legal fan-out', async () => {
    const chainToOutput = ok(placeStep(chain(2), 'output', { kind: 'after', nodeId: 'agent_2' }));
    const result = ok(
      connectPorts(chainToOutput.draft, {
        source: 'agent_1',
        sourcePort: 'out',
        target: chainToOutput.nodeId,
        targetPort: 'in',
      }),
    );
    renderEditor(result.draft);
    await userEvent.click(canvasNode('agent_1'));
    const settings = within(
      screen.getByRole('complementary', { name: messages.TeamEditor.inspector }),
    );
    const fix = settings.getAllByRole('button', { name: /Final result.*Join/i })[0];
    if (!fix) throw new Error('Missing Join location');
    await userEvent.click(fix);
    expect(canvasNode(chainToOutput.nodeId)).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the relationship and distinct replace and parallel actions for a selected control line', async () => {
    const draft = ok(placeStep(chain(2), 'agent', { kind: 'empty' })).draft;
    const editor = renderEditor(draft);
    const [edge] = draft.definition.controlEdges;
    if (!edge) throw new Error('Missing original connection');
    await userEvent.click(canvasNode('agent_1'));
    await userEvent.click(
      screen.getByRole('button', { name: 'Edit connection from Agent 1 to Agent 2' }),
    );
    await waitFor(() => expect(screen.getByText('Runs next')).toBeVisible());
    await choose('Change target', /Agent 3/);
    expect(editor.getState().draft.definition.controlEdges).toMatchObject([
      { id: edge.id, target: 'agent_3' },
    ]);
    await choose('Add parallel step', /Agent 2/);
    expect(editor.getState().draft.definition.controlEdges).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(editor.getState().draft.definition.controlEdges).toMatchObject([{ target: 'agent_2' }]);
  });

  it('configures the shared Advisor for all workers once, and cancels draft settings without an undo entry', async () => {
    const draft = chain(2);
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    const open = () => user.click(screen.getByRole('button', { name: 'Add shared Advisor' }));
    await open();
    await user.clear(screen.getByRole('textbox', { name: 'Review principles' }));
    await user.type(screen.getByRole('textbox', { name: 'Review principles' }), 'Discard this');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(editor.getState().draft).toBe(draft);
    expect(editor.getState().canUndo).toBe(false);

    await open();
    const principles = screen.getByRole('textbox', { name: 'Review principles' });
    expect(principles).not.toHaveValue('Discard this');
    await user.clear(principles);
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();
    await user.type(principles, 'Check the evidence');
    expect(screen.getByRole('radio', { name: 'Entire team' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const applied = editor.getState().draft;
    expect(applied.definition.sharedOutrider).toEqual({
      modelProfile: 'model-a',
      principles: 'Check the evidence',
      targets: { kind: 'all' },
    });
    expect(applied.definition.nodes).toEqual(draft.definition.nodes);
    expect(editor.getState().past).toEqual([draft]);

    await user.click(screen.getByRole('button', { name: 'Advisor · Entire team' }));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(editor.getState().draft).toBe(applied);
    expect(editor.getState().past).toEqual([draft]);
    act(() =>
      editor.getState().applyDraft(ok(placeStep(applied, 'agent', { kind: 'empty' })).draft),
    );
    const outline = within(
      screen.getByRole('complementary', { name: messages.TeamEditor.outline }),
    );
    await user.click(outline.getByRole('button', { name: 'Agent 3' }));
    await waitFor(() => expect(screen.getByText('Can ask the shared Advisor')).toBeVisible());
  });

  it('shows selected shared Advisor workers, excludes observers, and removes and restores the settings in one undo', async () => {
    const workers = patchNode(patchNode(chain(2), 'agent_1', { label: 'Writer' }), 'agent_2', {
      label: 'Writer',
    });
    const draft = ok(placeStep(workers, 'observer', { kind: 'after', nodeId: 'agent_1' })).draft;
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add shared Advisor' }));
    await user.click(screen.getByRole('radio', { name: 'Select workers' }));
    await user.click(screen.getByRole('checkbox', { name: 'Writer (agent_1)' }));
    expect(screen.queryByRole('checkbox', { name: /Advisor/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    const configured = editor.getState().draft;
    expect(configured.definition.sharedOutrider?.targets).toEqual({
      kind: 'selected',
      nodeIds: ['agent_1'],
    });
    await user.click(canvasNode('agent_2'));
    await waitFor(() =>
      expect(screen.getByText('Outside the shared Advisor’s scope')).toBeVisible(),
    );
    await user.click(screen.getByRole('button', { name: 'Advisor · 1 worker' }));
    await user.click(screen.getByRole('button', { name: 'Remove shared Advisor' }));
    expect(editor.getState().draft.definition).toEqual(draft.definition);
    act(() => editor.getState().undo());
    expect(editor.getState().draft).toBe(configured);
    expect(screen.getByRole('button', { name: 'Advisor · 1 worker' })).toBeVisible();
  });

  it('explains in Korean why a worker cannot ask the shared Advisor when the question limit is zero', async () => {
    const draft = chain(1);
    const editor = createEditorStore({
      ...draft,
      definition: { ...draft.definition, limits: { ...draft.definition.limits, maxQuestions: 0 } },
    });
    render(
      <IntlProvider locale="ko" messages={koMessages}>
        <StudioStoresProvider editor={editor} session={sessionStore()}>
          <TeamEditor editor={editor} />
        </StudioStoresProvider>
      </IntlProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '공통 어드바이저 추가' }));
    expect(screen.getByRole('radio', { name: '팀 전체' })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(screen.getByText('팀의 질문 한도가 0입니다.')).toBeVisible());
    await user.click(screen.getByRole('radio', { name: '직접 선택' }));
    expect(screen.getByRole('checkbox', { name: 'Agent 1' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(editor.getState().canUndo).toBe(false);
  });

  it('shows the actual output source and offers a separate edit after insertion', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(1), 'output', { kind: 'after', nodeId: 'agent_1' }),
    );
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    expect(canvasNode(nodeId)).toHaveTextContent('Result to receive · Agent 1');
    await user.click(canvasNode('agent_1'));
    await user.click(screen.getByRole('button', { name: 'Add Agent' }));
    await chooseWriting();
    expect(canvasNode(nodeId)).toHaveTextContent('Result to receive · Agent 1');
    await user.click(screen.getByRole('button', { name: 'Use Writing’s result' }));
    expect(canvasNode(nodeId)).toHaveTextContent('Result to receive · Writing');
    act(() => editor.getState().undo());
    expect(canvasNode(nodeId)).toHaveTextContent('Result to receive · Agent 1');
    act(() => editor.getState().undo());
    expect(editor.getState().draft).toBe(draft);
  });

  it('keeps a source change local until applied and tracks a renamed source', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(2), 'output', { kind: 'after', nodeId: 'agent_2' }),
    );
    const editor = renderEditor(draft);
    const user = userEvent.setup();
    await user.click(canvasNode(nodeId));
    await user.click(screen.getByRole('button', { name: 'Change result source' }));
    await choose('Result source for text', 'Agent 1');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(editor.getState().draft).toBe(draft);
    act(() => editor.getState().applyDraft(patchNode(draft, 'agent_2', { label: 'Editor' })));
    expect(canvasNode(nodeId)).toHaveTextContent('Result to receive · Editor');
  });

  it('repairs an empty output and explicitly chooses which of two named inputs to change', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(2), 'output', { kind: 'after', nodeId: 'agent_2' }),
    );
    const editor = renderEditor(patchNode(draft, nodeId, { inputBindings: [] }));
    const user = userEvent.setup();
    const input = async (button: string, name: string, producer: string) => {
      await user.click(screen.getByRole('button', { name: button }));
      const result = screen.getByRole('group', { name: 'Results to receive' });
      const label = within(result).getByRole('textbox', { name: 'Name' });
      await user.clear(label);
      await user.type(label, name);
      await choose(`Result source for ${name}`, producer);
      await user.click(within(result).getByRole('button', { name: 'Apply' }));
    };
    expect(canvasNode(nodeId)).toHaveTextContent('Choose result to receive');
    await user.click(canvasNode(nodeId));
    await input('Choose result to receive', 'draft', 'Agent 1');
    await input('Add result', 'proof', 'Agent 2');
    expect(canvasNode(nodeId)).toHaveTextContent('Results to receive · 2');
    await user.click(screen.getByRole('button', { name: 'Change source for proof' }));
    await choose('Result source for proof', 'Agent 1');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(
      editor.getState().draft.definition.nodes.find((node) => node.id === nodeId),
    ).toMatchObject({
      inputBindings: [
        { name: 'draft', kind: 'task_output', sourceNodeId: 'agent_1' },
        { name: 'proof', kind: 'task_output', sourceNodeId: 'agent_1' },
      ],
    });
  });

  it('puts the add button on the team row of the outline, with no heading over the outline', () => {
    renderEditor(chain(1));
    const outline = screen.getByRole('complementary', { name: messages.TeamEditor.outline });
    expect(outline.querySelector('h2')).toBeNull();
    expect(outline.textContent).not.toContain('Structure');
    const add = screen.getByRole('button', { name: messages.TeamEditor.addStep });
    const problems = screen.getByRole('button', { name: /problems?$/ });
    // The team row holds the team name, its problems and the add button.
    expect(add.parentElement).toBe(problems.parentElement);
  });

  it('names the reviewer in the canvas mark of a missing-criteria warning', () => {
    const { draft } = ok(applyPattern(chain(1), 'reviewLoop', ['agent_1']));
    const contracts = new Map(draft.definition.roles.map((r) => [r.id, r.outputContract]));
    const reviewer = draft.definition.nodes.find(
      (n) => n.type === 'agent' && contracts.get(n.roleId) === 'review',
    );
    if (reviewer?.type !== 'agent' || reviewer.invocation === 'observer')
      throw new Error('the pattern made no reviewer');
    renderEditor(
      patchNode(draft, reviewer.id, {
        inputBindings: reviewer.inputBindings.filter((b) => b.kind !== 'run_input'),
      }),
    );
    const mark = canvasNode(reviewer.id).querySelector('[data-problem]');
    expect(mark?.getAttribute('title')).toContain(
      `${reviewer.label} does not get the criteria, so its review cannot check them.`,
    );
  });

  it('reports a role whose model profile is not installed only while some profile is', () => {
    // An agent wired to an output has no other problem; its role names the default profile.
    const team = ok(placeStep(chain(1), 'output', { kind: 'after', nodeId: 'agent_1' })).draft;
    const profile = team.definition.roles[0]?.modelProfile ?? '';
    const problems = () => screen.getByRole('button', { name: /problems?$/ }).textContent;
    // With no profile installed there is nothing to compare with, and the model is missing for
    // every team alike: the team is not the place that says so.
    renderEditor(team, []);
    expect(problems()).toBe('No problems');
    cleanup();
    renderEditor(team, [{ profileId: profile, label: 'Installed', available: true }]);
    expect(problems()).toBe('No problems');
    cleanup();
    renderEditor(team, [{ profileId: `${profile}-other`, label: 'Another', available: true }]);
    expect(problems()).toBe('1 problem');
  });

  it('lists the problems and brings the chosen one into view', async () => {
    // A rule reads the agent's output, so what is left is its unconnected branches.
    const review = ok(placeStep(chain(1), 'rule', { kind: 'after', nodeId: 'agent_1' }));
    renderEditor(review.draft);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /problems?$/ })));
    const item = screen
      .getAllByRole('button', { name: /A branch of this decision is not connected/ })
      .at(0) as HTMLElement;
    await act(async () => fireEvent.click(item));
    expect(canvasNode(review.nodeId).getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    [{ maxIterations: undefined }, messages.Validation.codes.LOOP_MAX_ITERATIONS],
    [
      { limitPolicy: { kind: 'raise_reasoning', level: 'off' } },
      messages.Validation.codes.LOOP_REASONING_OFF,
    ],
  ])('names a Loop limit problem in its own words (%o)', async (change, words) => {
    const wrapped = ok(wrapIn(chain(2), ['agent_1'], 'loop'));
    renderEditor(patchNode(wrapped.draft, wrapped.nodeId, change));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /problems?$/ })));
    const named = screen.getAllByRole('button').filter((b) => b.textContent?.includes(words));
    expect(named.length).toBeGreaterThan(0);
  });

  it('has no problems after a check loop wraps the step before a parallel split', () => {
    const chained = ok(placeStep(chain(4), 'output', { kind: 'after', nodeId: 'agent_4' })).draft;
    const split = ok(applyPattern(chained, 'parallel', ['agent_3'])).draft;
    renderEditor(ok(applyPattern(split, 'checkLoop', ['agent_2'])).draft);
    expect(screen.getByRole('button', { name: /problems?$/ }).textContent).toBe('No problems');
  });

  it('offers only agents in the flow as input sources', async () => {
    const draft = patchNode(chain(3), 'agent_2', { invocation: 'callable' });
    renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode('agent_3')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.otherMaterial }));
    await act(async () => fireEvent.click(screen.getByRole('combobox', { name: 'From' })));
    const sources = screen.getAllByRole('option').map((o) => o.textContent);
    expect(sources).toContain('Agent 1');
    expect(sources).not.toContain('Agent 2');
  });

  it('keeps drawing when an undo removes a box that is still animating in', async () => {
    const editor = renderEditor(chain(1));
    const team = ok(placeStep(chain(1), 'team', { kind: 'after', nodeId: 'agent_1' }));
    await act(async () => editor.getState().applyDraft(team.draft));
    await act(async () => editor.getState().undo());
    expect(canvasNode('agent_1')).toBeTruthy();
    expect(canvasNode(team.nodeId)).toBeNull();
  });

  it('offers a referenced Team as an input source and takes inputs on it', async () => {
    const draft = chain(2);
    draft.definition.nodes.push({
      id: 'saved_team',
      type: 'team',
      label: 'Saved team',
      source: { kind: 'reference', corralId: 'y', definitionRevision: 1 },
    });
    const editor = renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode('agent_2')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.otherMaterial }));
    await act(async () => fireEvent.click(screen.getByRole('combobox', { name: 'From' })));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toContain('Saved team');
    await act(async () =>
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }),
    );
    await act(async () => fireEvent.click(canvasNode('saved_team')));
    expect(screen.getByRole('group', { name: 'Inputs' })).toBeTruthy();
    await choose('From', 'Agent 2');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add' })));
    expect(
      editor.getState().draft.definition.nodes.find((n) => n.id === 'saved_team'),
    ).toMatchObject({ inputBindings: [{ kind: 'task_output', sourceNodeId: 'agent_2' }] });
  });

  it('adds a specific-version input only with the version it names', async () => {
    const editor = renderEditor(chain(1));
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.otherMaterial }));
    await choose('Kind', 'Specific version');
    const add = screen.getByRole('button', { name: 'Add' });
    expect(add.hasAttribute('disabled') || add.getAttribute('aria-disabled') === 'true').toBe(true);
    await act(async () =>
      fireEvent.change(screen.getByRole('textbox', { name: 'Result version' }), {
        target: { value: 'av_draft_2' },
      }),
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add' })));
    const node = editor.getState().draft.definition.nodes.find((n) => n.id === 'agent_1');
    expect(
      node?.type === 'agent' && node.invocation !== 'observer' && node.inputBindings.at(-1),
    ).toMatchObject({
      kind: 'explicit_version',
      artifactVersionId: 'av_draft_2',
    });
  });

  it('connects two steps without a pointer drag', async () => {
    const draft = ok(placeStep(chain(1), 'agent', { kind: 'empty' })).draft;
    const editor = renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await choose('Connect out to…', 'Agent 2');
    expect(editor.getState().draft.definition.controlEdges).toEqual([
      expect.objectContaining({ source: 'agent_1', sourcePort: 'out', target: 'agent_2' }),
    ]);
  });

  it('chooses a saved image profile instead of typing its id', async () => {
    const editor = renderEditor(chain(1), undefined, [
      { profileId: 'illustration', label: 'illustration · gpt-image-1' },
      { profileId: 'keyed:gpt-image-1', label: 'keyed:gpt-image-1 · gpt-image-1' },
    ]);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.advanced }));
    expect(screen.queryByRole('textbox', { name: /Image profile/ })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('switch', { name: 'Generate images' })));
    expect(screen.queryByRole('textbox', { name: /Image profile/ })).toBeNull();
    await choose('Image profile', 'illustration · gpt-image-1');
    expect(editor.getState().draft.definition.roles[0]?.imageProfile).toBe('illustration');
  });

  it('keeps a role image profile id that is not in the saved list', async () => {
    const draft = updateNode(chain(1), 'agent_1', {
      generateImage: true,
      imageProfile: 'legacy_hand',
    });
    const editor = renderEditor(draft, undefined, [
      { profileId: 'illustration', label: 'illustration · gpt-image-1' },
    ]);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.advanced }));
    expect(screen.queryByRole('textbox', { name: /Image profile/ })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Image profile' }).textContent).toContain(
      `legacy_hand (${messages.Inspector.imageProfileMissing})`,
    );
    expect(editor.getState().draft.definition.roles[0]?.imageProfile).toBe('legacy_hand');
  });

  it('applies a review loop to the selection from the command menu', async () => {
    const editor = renderEditor(chain(2));
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await act(async () => fireEvent.keyDown(canvasNode('agent_1'), { key: 'k', ctrlKey: true }));
    await act(async () =>
      fireEvent.click(screen.getByRole('option', { name: /Wrap in a review Loop/ })),
    );
    const { nodes } = editor.getState().draft.definition;
    const loop = nodes.find((n) => n.type === 'loop');
    expect(nodes.find((n) => n.id === 'agent_1')?.parentId).toBe(loop?.id);
    expect(nodes.some((n) => n.type === 'decision' && n.mode === 'review')).toBe(true);
    expect(nodes.some((n) => n.type === 'decision' && n.mode === 'approval')).toBe(false);
  });
});

// Advisors in the editor (docs/specs/features/canvas.md rules 3, 4, 5 and 11).
describe('team editor: advisors', () => {
  const advisorIn = (draft: EditorDraft) =>
    draft.definition.nodes.find((n) => n.type === 'agent' && n.invocation === 'observer');
  const watchedBy = (draft: EditorDraft, advisor: string) =>
    draft.definition.capabilityLinks
      .filter((l) => l.kind === 'advise' && l.sourceNodeId === advisor)
      .map((l) => l.targetNodeId)
      .sort();
  const addAdvisor = () =>
    act(async () =>
      fireEvent.click(
        within(screen.getByRole('toolbar', { name: messages.TeamEditor.palette })).getByRole(
          'button',
          { name: `Add ${messages.TeamEditor.kinds.observer}` },
        ),
      ),
    );

  it('watches A from above the flow, adds B in its sheet, and keeps out of a Loop (canvas.feature)', async () => {
    const draft = chain(2);
    const editor = renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await addAdvisor();
    const advisor = advisorIn(editor.getState().draft);
    if (!advisor) throw new Error('no advisor was added');
    expect(watchedBy(editor.getState().draft, advisor.id)).toEqual(['agent_1']);
    // No control ports, and the run order is what it was.
    expect(document.querySelector(`[data-port^="${advisor.id}:"]`)).toBeNull();
    expect(editor.getState().draft.definition.controlEdges).toEqual(draft.definition.controlEdges);
    const top = (id: string) => {
      const match = /translate\(-?[\d.]+px(?:,\s*(-?[\d.]+)px)?\)/.exec(
        canvasNode(id).style.transform,
      );
      return match ? Number(match[1] ?? 0) : Number.NaN;
    };
    expect(top(advisor.id)).toBeLessThan(top('agent_1'));
    await choose(messages.Inspector.addWatched, 'Agent 2');
    expect(watchedBy(editor.getState().draft, advisor.id)).toEqual(['agent_1', 'agent_2']);
    // Drawn dash-dot: neither the solid control line nor the dashed call link.
    const drawn = [...document.querySelectorAll('[data-team-canvas] [data-edge^="link_"]')].map(
      (g) => g.querySelectorAll('path')[1]?.getAttribute('stroke-dasharray'),
    );
    expect(drawn).toHaveLength(2);
    for (const dashes of drawn) expect(dashes?.split(' ').length).toBe(4);
    const control = document.querySelector('[data-team-canvas] [data-edge^="edge_"]');
    expect(control?.querySelectorAll('path')[1]?.getAttribute('stroke-dasharray')).toBeNull();
    await act(async () => fireEvent.click(canvasNode('agent_1'), { shiftKey: true }));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: messages.TeamEditor.wrapLoop })),
    );
    const { nodes } = editor.getState().draft.definition;
    const loop = nodes.find((n) => n.type === 'loop');
    expect(nodes.find((n) => n.id === 'agent_1')?.parentId).toBe(loop?.id);
    expect(nodes.find((n) => n.id === advisor.id)?.parentId).toBeUndefined();
  });

  it('saves and reopens an advisor the schema accepts with the same hash', async () => {
    const editor = renderEditor(chain(2));
    await act(async () => fireEvent.click(canvasNode('agent_2')));
    await addAdvisor();
    const saved = exportDefinition(editor.getState().draft);
    const parsed = CorralDefinition.safeParse(JSON.parse(saved));
    expect(parsed.success).toBe(true);
    const reopened = importDefinition(saved);
    if (!reopened.ok) throw new Error(reopened.errors.join('\n'));
    expect(definitionHash(reopened.draft.definition)).toBe(
      definitionHash(editor.getState().draft.definition),
    );
    cleanup();
    renderEditor(reopened.draft);
    const advisor = advisorIn(reopened.draft);
    expect(canvasNode(advisor?.id ?? '')).toBeTruthy();
    // The line carries no name: it is the only link of its kind.
    expect(screen.queryAllByText(messages.TeamEditor.links.advise)).toEqual([]);
    expect(document.querySelector('[data-edge="link_1"] title')?.textContent).toBe(
      'Advisor watches Agent 2',
    );
  });

  it('shows what is wrong with an advisor on its card, in its sheet and in the outline', async () => {
    const { draft, nodeId } = ok(placeStep(chain(2), 'observer', { kind: 'empty' }));
    renderEditor(draft);
    const text = messages.Validation.codes.ADVISOR_UNWATCHED.replace('{node}', 'Advisor');
    expect(canvasNode(nodeId).querySelector('[data-problem]')?.getAttribute('title')).toContain(
      text,
    );
    const outline = screen.getByRole('complementary', { name: messages.TeamEditor.outline });
    expect(
      within(outline)
        .getByRole('button', { name: /^Advisor/ })
        .querySelector('.text-destructive, .text-warning'),
    ).toBeTruthy();
    // Listed, but after the flow: it is not a step of it.
    const rows = within(outline)
      .getAllByRole('button', { pressed: false })
      .map((b) => b.textContent);
    expect(
      rows.filter((r) => r === 'Agent 1' || r === 'Agent 2' || r?.startsWith('Advisor')),
    ).toEqual(['Agent 1', 'Agent 2', expect.stringMatching(/^Advisor/)]);
    await act(async () => fireEvent.click(canvasNode(nodeId)));
    const sheet = screen.getByRole('complementary', { name: messages.TeamEditor.inspector });
    expect(
      within(sheet).getByRole('region', { name: messages.TeamEditor.issues }).textContent,
    ).toContain(text);
  });

  it('settles the advisor sheet: reads, watches and a review interval, but no inputs, output, calls or retry', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(1), 'observer', { kind: 'after', nodeId: 'agent_1' }),
    );
    const editor = renderEditor(
      patchNode(draft, nodeId, { review: { interval: 3, maxRequestsPerReview: 12 } }),
    );
    await act(async () => fireEvent.click(canvasNode(nodeId)));
    const sheet = screen.getByRole('complementary', { name: messages.TeamEditor.inspector });
    const inSheet = within(sheet);
    expect(inSheet.queryByRole('group', { name: messages.Inspector.inputs })).toBeNull();
    expect(inSheet.queryByRole('group', { name: messages.Inspector.calls })).toBeNull();
    expect(inSheet.queryByText(messages.Inspector.contract)).toBeNull();
    expect(inSheet.queryByText(messages.Inspector.advanced)).toBeNull();
    expect(inSheet.queryByText(messages.TeamEditor.fields.retry)).toBeNull();
    expect(inSheet.queryByRole('switch', { name: messages.Inspector.fileTools })).toBeNull();
    expect(inSheet.getByRole('radio', { name: messages.Inspector.observer })).toBeTruthy();
    for (const tool of Object.values(messages.Inspector.readTool))
      expect(inSheet.getByRole('checkbox', { name: tool })).toBeTruthy();
    expect(inSheet.getByRole('button', { name: 'Stop watching Agent 1' })).toBeTruthy();
    await act(async () =>
      fireEvent.change(inSheet.getByRole('spinbutton', { name: messages.Inspector.reviewField }), {
        target: { value: '5' },
      }),
    );
    const advisor = editor.getState().draft.definition.nodes.find((n) => n.id === nodeId);
    expect(advisor).toMatchObject({ review: { interval: 5, maxRequestsPerReview: 12 } });
    await act(async () =>
      fireEvent.click(inSheet.getByRole('checkbox', { name: messages.Inspector.readTool.search })),
    );
    const role = editor
      .getState()
      .draft.definition.roles.find((r) => advisor?.type === 'agent' && r.id === advisor.roleId);
    expect(role?.allowedWorkTools).not.toContain('search');
    await act(async () =>
      fireEvent.click(inSheet.getByRole('button', { name: 'Stop watching Agent 1' })),
    );
    expect(editor.getState().draft.definition.capabilityLinks).toEqual([]);
  });

  it('names the advisor card with its kind and draws its links behind the cards', () => {
    const added = ok(placeStep(chain(2), 'observer', { kind: 'after', nodeId: 'agent_2' }));
    renderEditor(patchNode(added.draft, added.nodeId, { label: 'Fact checker' }));
    const card = canvasNode(added.nodeId);
    // Its kind is said on its own, not only inside the prompt or a problem.
    expect(within(card).getByText(messages.TeamEditor.kinds.observer)).toBeTruthy();
    const lines = document.querySelector('[data-team-canvas] svg') as Element;
    // Later siblings paint over earlier ones: the lines come before every card.
    for (const id of [added.nodeId, 'agent_1', 'agent_2'])
      expect(lines.compareDocumentPosition(canvasNode(id)) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
  });

  it('shows no Start on an advisor even when a draft names it the start', () => {
    const added = ok(placeStep(chain(2), 'observer', { kind: 'after', nodeId: 'agent_1' }));
    renderEditor({
      ...added.draft,
      definition: { ...added.draft.definition, entryNodeId: added.nodeId },
    });
    expect(canvasNode(added.nodeId).textContent).not.toContain(messages.TeamEditor.start);
  });

  it('moves focus to the next chip, then to the add list, as watched agents are removed', async () => {
    let { draft, nodeId } = ok(
      placeStep(chain(3), 'observer', { kind: 'after', nodeId: 'agent_1' }),
    );
    for (const agent of ['agent_2', 'agent_3']) {
      const linked = watchAgent(draft, nodeId, agent);
      if (!linked.ok) throw new Error(linked.reason);
      draft = linked.draft;
    }
    renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode(nodeId)));
    const chip = (name: string) => screen.getByRole('button', { name: `Stop watching ${name}` });
    chip('Agent 2').focus();
    await act(async () => fireEvent.click(chip('Agent 2')));
    expect(document.activeElement).toBe(chip('Agent 3'));
    const add = () => screen.getByRole('combobox', { name: messages.Inspector.addWatched });
    await act(async () => fireEvent.click(chip('Agent 3')));
    expect(document.activeElement).toBe(add());
    chip('Agent 1').focus();
    await act(async () => fireEvent.click(chip('Agent 1')));
    expect(document.activeElement).toBe(add());
  });

  it('keeps the review interval a whole number of at least one', async () => {
    const { draft, nodeId } = ok(
      placeStep(chain(2), 'observer', { kind: 'after', nodeId: 'agent_1' }),
    );
    const editor = renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode(nodeId)));
    const field = screen.getByRole('spinbutton', { name: messages.Inspector.reviewField });
    for (const value of ['0', '-2', '1.5']) {
      await act(async () => fireEvent.change(field, { target: { value } }));
      expect(
        editor.getState().draft.definition.nodes.find((n) => n.id === nodeId),
      ).not.toHaveProperty('review');
    }
  });

  it('lists only agents in the flow and callable agents to watch', async () => {
    let draft = ok(placeStep(chain(2), 'agent', { kind: 'empty' })).draft;
    draft = patchNode(draft, 'agent_3', { invocation: 'callable', label: 'Helper' });
    draft = ok(placeStep(draft, 'output', { kind: 'after', nodeId: 'agent_2' })).draft;
    draft = ok(placeStep(draft, 'review', { kind: 'after', nodeId: 'agent_1' })).draft;
    draft = ok(placeStep(draft, 'observer', { kind: 'empty' })).draft;
    const { draft: withAdvisor, nodeId } = ok(placeStep(draft, 'observer', { kind: 'empty' }));
    renderEditor(withAdvisor);
    await act(async () => fireEvent.click(canvasNode(nodeId)));
    await act(async () =>
      fireEvent.click(screen.getByRole('combobox', { name: messages.Inspector.addWatched })),
    );
    expect(
      screen
        .getAllByRole('option')
        .map((o) => o.textContent)
        .sort(),
    ).toEqual(['Agent 1', 'Agent 2', 'Helper'].sort());
  });

  it('shows work style settings and replacement only on a work seat', async () => {
    const added = ok(placeStep(chain(2), 'observer', { kind: 'after', nodeId: 'agent_1' }));
    const editor = createEditorStore(added.draft);
    render(
      <IntlProvider locale="en" messages={messages}>
        <StudioStoresProvider editor={editor} session={sessionStore()}>
          <TeamEditor editor={editor} roleSettings={() => <p>Work style here</p>} />
        </StudioStoresProvider>
      </IntlProvider>,
    );
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.advanced }));
    await waitFor(() => expect(screen.getByText('Work style here')).toBeVisible());
    const sheet = screen.getByRole('complementary', { name: messages.TeamEditor.inspector });
    const replace = await replacementAction(sheet);
    await waitFor(() => expect(replace).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await act(async () => fireEvent.click(canvasNode(added.nodeId)));
    expect(screen.queryByText('Work style here')).toBeNull();
    const actions = within(sheet).queryByRole('button', { name: messages.Inspector.seatActions });
    if (actions) await userEvent.click(actions);
    expect(screen.queryByRole('menuitem', { name: messages.Inspector.replaceAgent })).toBeNull();
  });

  it('adds an advisor from ⌘K watching a selected callable agent, not in the flow’s place', async () => {
    const draft = patchNode(ok(placeStep(chain(2), 'agent', { kind: 'empty' })).draft, 'agent_3', {
      invocation: 'callable',
    });
    const editor = renderEditor(draft);
    await act(async () => fireEvent.click(canvasNode('agent_3')));
    await act(async () => fireEvent.keyDown(canvasNode('agent_3'), { key: 'k', ctrlKey: true }));
    const option = screen.getByRole('option', { name: /Add Advisor/ });
    expect(option.textContent).toContain('watching Agent 3');
    await act(async () => fireEvent.click(option));
    const advisor = advisorIn(editor.getState().draft);
    expect(watchedBy(editor.getState().draft, advisor?.id ?? '')).toEqual(['agent_3']);
  });

  it('turns an agent into an advisor from its sheet', async () => {
    const editor = renderEditor(chain(2));
    await act(async () => fireEvent.click(canvasNode('agent_2')));
    await userEvent.click(screen.getByRole('button', { name: messages.Inspector.advanced }));
    await act(async () =>
      fireEvent.click(screen.getByRole('radio', { name: messages.Inspector.observer })),
    );
    const node = editor.getState().draft.definition.nodes.find((n) => n.id === 'agent_2');
    expect(node).toMatchObject({ invocation: 'observer' });
    expect(editor.getState().draft.definition.controlEdges).toEqual([]);
    expect(screen.queryByRole('group', { name: messages.Inspector.inputs })).toBeNull();
  });
});

describe('team editor: choosing an agent', () => {
  const releaseCheck: AgentRole = {
    id: 'release',
    name: 'Release check',
    prompt: 'Check the release notes against the change.',
    modelProfile: 'model-b',
    allowedWorkTools: ['write_artifact', 'read_file'],
    allowedCollaborationTools: ['read_artifact', 'submit_result'],
    outputContract: 'review',
    harness: { profileId: 'careful', revision: 2 },
  };
  const otherTeams: TeamReference[] = [
    { corralId: 'harbor', definitionRevision: 3, name: 'Harbor', agents: [{ role: releaseCheck }] },
  ];
  const presetNames = [
    'Design',
    'Implementation',
    'Cause investigation',
    'Review',
    'Challenge',
    'Verification',
    'Judging',
    'Explanation',
    'Research',
    'Writing',
  ];

  function renderWith(
    draft: EditorDraft,
    options: { locale?: 'en' | 'ko'; teams?: TeamReference[] } = {},
  ) {
    const editor = createEditorStore(draft);
    const locale = options.locale ?? 'en';
    const view = render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? koMessages : messages}>
        <StudioStoresProvider editor={editor} session={sessionStore()}>
          <TeamEditor editor={editor} teams={options.teams ?? otherTeams} />
        </StudioStoresProvider>
      </IntlProvider>,
    );
    return { editor, view };
  }
  const roleOf = (draft: EditorDraft, nodeId: string) => {
    const node = draft.definition.nodes.find((n) => n.id === nodeId);
    return draft.definition.roles.find((r) => node?.type === 'agent' && r.id === node.roleId);
  };

  it('is a command in ⌘K and an action in the agent sheet', async () => {
    renderWith(chain(2));
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    const sheet = screen.getByRole('complementary', { name: 'Settings' });
    const replace = await replacementAction(sheet);
    await waitFor(() => expect(replace).toBeVisible());
    await userEvent.keyboard('{Escape}');
    await act(async () => fireEvent.keyDown(canvasNode('agent_1'), { key: 'k', ctrlKey: true }));
    expect(screen.getByRole('option', { name: /Add Agent/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Import role/ })).toBeNull();
  });

  it('lists the presets first, then the roles of the other saved teams', async () => {
    renderWith(chain(1));
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    const sheet = screen.getByRole('complementary', { name: 'Settings' });
    await userEvent.click(await replacementAction(sheet));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('tab', { name: 'Built-in' })).toHaveAttribute('aria-selected', 'true');
    expect(
      dialog
        .getAllByRole('listitem')
        .map((li) => within(li).getByRole('button').getAttribute('aria-label')),
    ).toEqual(presetNames);
    await userEvent.click(dialog.getByRole('tab', { name: 'Other teams' }));
    expect(dialog.getByRole('button', { name: 'Release check' })).toHaveAccessibleDescription(
      /Harbor.*Check the release notes/,
    );
  });

  it('copies the chosen role onto the selected agent from the sheet', async () => {
    const draft = chain(2);
    const { editor } = renderWith(draft);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    const sheet = screen.getByRole('complementary', { name: 'Settings' });
    await userEvent.click(await replacementAction(sheet));
    await userEvent.click(screen.getByRole('tab', { name: 'Other teams' }));
    await userEvent.click(screen.getByRole('button', { name: /^Release check/ }));
    const preview = within(screen.getByRole('dialog'));
    expect(
      preview.getByRole('heading', { name: 'Replace with the agent “Release check”' }),
    ).toBeVisible();
    expect(preview.getByRole('heading', { name: 'What changes' })).toBeVisible();
    expect(preview.getByText('Base instructions')).toBeVisible();
    expect(preview.getByText('Result format')).toBeVisible();
    expect(preview.queryByText('Role and source')).toBeNull();
    expect(preview.getByRole('heading', { name: 'What stays' })).toBeVisible();
    expect(preview.getByText(/Seat name, task, received materials, connections/)).toBeVisible();
    expect(editor.getState().draft).toBe(draft);
    await userEvent.click(preview.getByRole('button', { name: 'Cancel' }));
    expect(editor.getState().past).toHaveLength(0);
    await userEvent.click(await replacementAction(sheet));
    await userEvent.click(screen.getByRole('tab', { name: 'Other teams' }));
    await userEvent.click(screen.getByRole('button', { name: /^Release check/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(editor.getState().past).toEqual([draft]);
    const next = editor.getState().draft;
    expect(roleOf(next, 'agent_1')).toMatchObject({
      prompt: releaseCheck.prompt,
      outputContract: 'review',
      modelProfile: 'model-b',
      harness: releaseCheck.harness,
    });
    expect(next.definition.nodes.find((n) => n.id === 'agent_1')?.label).toBe('Agent 1');
    expect(roleOf(next, 'agent_2')).toEqual(roleOf(draft, 'agent_2'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => editor.getState().undo());
    expect(editor.getState().draft).toBe(draft);
  });

  it('works from the keyboard alone and gives focus back to the editor', async () => {
    const before = chain(1);
    const { editor, view } = renderWith(before);
    const user = userEvent.setup();
    await act(async () => canvasNode('agent_1').focus());
    await user.keyboard('{Enter}');
    expect(canvasNode('agent_1').getAttribute('aria-pressed')).toBe('true');
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('add agent{Enter}');
    const search = screen.getByRole('textbox', { name: 'Find an agent' });
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard('release{Tab}{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Other teams' })).toHaveFocus();
    await user.keyboard('{Tab}');
    expect(screen.getByRole('button', { name: /^Release check/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(roleOf(editor.getState().draft, 'agent_1')).toBe(roleOf(before, 'agent_1'));
    expect(roleOf(editor.getState().draft, 'agent_2')?.prompt).toBe(releaseCheck.prompt);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(view.container.contains(document.activeElement)).toBe(true);
  });

  it('adds an agent named after the role when nothing is selected', async () => {
    const { editor } = renderWith(chain(1));
    await act(async () =>
      fireEvent.keyDown(document.querySelector('[data-team-canvas]') as HTMLElement, {
        key: 'k',
        ctrlKey: true,
      }),
    );
    await act(async () => fireEvent.click(screen.getByRole('option', { name: /Add Agent/ })));
    await userEvent.click(screen.getByRole('button', { name: 'Design' }));
    const added = editor
      .getState()
      .draft.definition.nodes.find((n) => n.type === 'agent' && n.id !== 'agent_1');
    expect(added?.label).toBe('Design');
    expect(canvasNode(added?.id as string).getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the presets in Korean on the Korean screen', async () => {
    renderWith(chain(1), { locale: 'ko' });
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    const sheet = screen.getByRole('complementary', { name: '설정' });
    await userEvent.click(await replacementAction(sheet, koMessages));
    const options = screen
      .getAllByRole('listitem')
      .map((li) => within(li).getByRole('button').getAttribute('aria-label'));
    for (const name of [
      '설계',
      '구현',
      '원인 조사',
      '검토',
      '반증',
      '검증',
      '심사',
      '설명',
      '조사',
      '작성',
    ])
      expect(options).toContain(name);
    expect(options).not.toContain('Implementation');
  });

  it('explains a refused replacement and retains the plan owner and draft', async () => {
    const before = updateNode(chain(2), 'agent_1', { teamPlanOwner: true });
    const { editor } = renderWith(before);
    await act(async () => fireEvent.click(canvasNode('agent_1')));
    const sheet = screen.getByRole('complementary', { name: 'Settings' });
    await userEvent.click(await replacementAction(sheet));
    await userEvent.click(screen.getByRole('tab', { name: 'Other teams' }));
    await userEvent.click(screen.getByRole('button', { name: /^Release check/ }));
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
      messages.TeamEditor.rejected.movePlanOwner,
    );
    expect(editor.getState().draft).toBe(before);
    expect(editor.getState().past).toHaveLength(0);
    expect(screen.getByText(messages.TeamEditor.rejected.movePlanOwner)).toBeTruthy();
  });
});

it('adds the first agent and then submits its output in one edit per action', async () => {
  const editor = renderEditor(emptyDraft());
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Add the first agent' }));
  const [agent] = editor.getState().draft.definition.nodes;
  expect(agent?.type).toBe('agent');
  await user.click(screen.getByRole('button', { name: 'Use this result as the final output' }));
  const { nodes, controlEdges } = editor.getState().draft.definition;
  expect(nodes[1]).toMatchObject({
    type: 'output',
    inputBindings: [{ kind: 'task_output', sourceNodeId: agent?.id }],
  });
  expect(controlEdges).toMatchObject([{ source: agent?.id, target: nodes[1]?.id }]);
  expect(editor.getState().past).toHaveLength(2);
});

it('names each palette step in a kit tooltip, not the browser title', async () => {
  renderEditor(emptyDraft());
  const review = within(screen.getByRole('toolbar', { name: 'Steps' })).getByRole('button', {
    name: 'Add Review',
  });
  expect(review).not.toHaveAttribute('title');
  review.focus();
  const tip = await screen.findByRole('tooltip');
  expect(tip).toHaveTextContent('Review · Passes the work or sends it back');
  // Leave no tooltip open for the next test.
  review.blur();
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
});

it('shows the Commands shortcut as this platform writes it, Ctrl and K off a Mac', () => {
  renderEditor(emptyDraft());
  const commands = screen.getByRole('button', { name: /^Commands/ });
  expect(commands.textContent).toContain('Ctrl');
  expect(commands.textContent).not.toContain('⌘');
});
