import { assert, describe, expect, it } from 'vitest';
import type {
  RunAgentGraph,
  RunAgentGraphNode,
  RunAgentGraphRelation,
} from '../src/run/agent-graph.ts';
import {
  type AgentGraphPosition,
  cardRect,
  crossesRect,
  type LayoutWork,
  layoutRunAgents,
} from '../src/run/agent-graph-layout.ts';
import { openMidpoint, routeRelation, TILE } from '../src/run/agent-graph-routes.ts';
import { reportedRoutes } from '../src/run/reported-graph.ts';

function node(id: string, lead = false): RunAgentGraphNode {
  return {
    id,
    label: id,
    executionIds: [`execution_${id}`],
    summary: { status: 'done', previousFailures: 0 },
    lead,
  };
}

function relation(source: string, target: string): RunAgentGraphRelation {
  return {
    id: `${source}-${target}`,
    source,
    target,
    kind: 'delegate',
    count: 1,
    activeCount: 0,
    failedCount: 0,
    executionIds: [`execution_${source}`, `execution_${target}`],
    artifactVersionIds: [],
  };
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function graphOf(leads: string[], others: string[], pairs: [string, string][]): RunAgentGraph {
  return {
    nodes: [...leads.map((id) => node(id, true)), ...others.map((id) => node(id))],
    relations: pairs.map(([source, target]) => relation(source, target)),
  };
}

function required<T>(map: ReadonlyMap<string, T>, id: string) {
  const value = map.get(id);
  assert.isDefined(value, id);
  return value;
}

/** Every drawn line, as the stage routes it. */
function routes(graph: RunAgentGraph, positions: Map<string, AgentGraphPosition>) {
  const paths = reportedRoutes(graph, positions);
  if (paths.size)
    return graph.relations.map(({ source, target, id }) => ({
      source,
      target,
      route: required(paths, id),
    }));
  const leads = new Set(graph.nodes.filter((n) => n.lead).map((n) => n.id));
  const pairs = new Set(graph.relations.map((r) => JSON.stringify([r.source, r.target])));
  return [...pairs].map((key) => {
    const [source, target] = JSON.parse(key) as [string, string];
    const route = routeRelation({
      source,
      target,
      from: positions.get(source) as AgentGraphPosition,
      to: positions.get(target) as AgentGraphPosition,
      leads,
      opposite: pairs.has(JSON.stringify([target, source])),
    });
    return { source, target, route };
  });
}

function collisions(graph: RunAgentGraph, positions: Map<string, AgentGraphPosition>) {
  const found: string[] = [];
  const cards = [...positions.values()].map(cardRect);
  for (const { source, target, route } of routes(graph, positions)) {
    const points = route.points;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1] as AgentGraphPosition;
      const b = points[i] as AgentGraphPosition;
      for (const [id, at] of positions) {
        if (id !== source && id !== target && crossesRect(a, b, cardRect(at)))
          found.push(`${source}>${target} card ${id}`);
      }
    }
    const marker = graph.relations.some((edge) => edge.kind === 'spawn')
      ? route.label
      : openMidpoint(route, cards).point;
    if (cards.some((box) => crossesRect(marker, marker, box)))
      found.push(`${source}>${target} hidden arrow`);
  }
  return found;
}

/** Cards that touch. */
function touching(positions: Map<string, AgentGraphPosition>) {
  const found: string[] = [];
  const tile = (at: AgentGraphPosition) => ({
    x0: at.x - TILE.halfWidth,
    x1: at.x + TILE.halfWidth,
    y0: at.y - TILE.halfHeight,
    y1: at.y + TILE.halfHeight,
  });
  const entries = [...positions];
  for (const [i, [a, at]] of entries.entries())
    for (const [b, bt] of entries.slice(i + 1)) {
      const one = tile(at);
      const other = tile(bt);
      if (one.x0 < other.x1 && other.x0 < one.x1 && one.y0 < other.y1 && other.y0 < one.y1)
        found.push(`${a}/${b}`);
    }
  return found;
}

function expectReadableLabels(graph: RunAgentGraph, placed: Map<string, AgentGraphPosition>) {
  const paths = reportedRoutes(graph, placed);
  const labels: AgentGraphPosition[] = [];
  for (const edge of graph.relations) {
    if (edge.kind !== 'message') continue;
    const { label } = required(paths, edge.id);
    expect(
      labels.filter((p) => Math.abs(p.x - label.x) < 96 && Math.abs(p.y - label.y) < 26),
      edge.id,
    ).toEqual([]);
    for (const [id, other] of paths) {
      if (id === edge.id) continue;
      const { x, y } = label;
      let from = other.points[0];
      assert.isDefined(from, id);
      for (const to of other.points.slice(1)) {
        expect(
          crossesRect(from, to, {
            x0: x - 22,
            x1: x + 22,
            y0: y - 14,
            y1: y + 14,
          }),
          `${edge.id} hides ${id}`,
        ).toBe(false);
        from = to;
      }
    }
    labels.push(label);
  }
}

describe('observed agent layout keeps lines off labels', () => {
  it('gives a direct report room beside the parent in an asymmetric fork', () => {
    const tree = graphOf(
      ['main'],
      ['first', 'second', 'one', 'two', 'three'],
      [
        ['main', 'first'],
        ['main', 'second'],
        ['first', 'one'],
        ['second', 'two'],
        ['second', 'three'],
      ],
    );
    for (const edge of tree.relations) edge.kind = 'spawn';
    tree.relations.push({ ...relation('two', 'main'), kind: 'message' });
    const placed = layoutRunAgents(tree);
    expect(collisions(tree, placed)).toEqual([]);
    expectReadableLabels(tree, placed);
  });

  it('routes a report across three branches without crossing siblings or their parents', () => {
    const tree = graphOf(
      ['main'],
      ['fees', 'rates', 'rules', 'local', 'foreign', 'discounts'],
      [
        ['main', 'fees'],
        ['main', 'rates'],
        ['main', 'rules'],
        ['fees', 'local'],
        ['rates', 'foreign'],
        ['rules', 'discounts'],
      ],
    );
    for (const edge of tree.relations) edge.kind = 'spawn';
    for (const [source, target] of [
      ['local', 'rules'],
      ['rules', 'local'],
      ['discounts', 'fees'],
      ['foreign', 'main'],
      ['discounts', 'local'],
    ] as const)
      tree.relations.push({ ...relation(source, target), kind: 'message' });
    const placed = layoutRunAgents(tree);
    expect(placed.size).toBe(tree.nodes.length);
    expect(touching(placed)).toEqual([]);
    expect(collisions(tree, placed)).toEqual([]);
    expectReadableLabels(tree, placed);
  });

  it('keeps each reported child below its parent when grandchildren message main and peers', () => {
    const tree = graphOf(
      ['lead'],
      ['first', 'audit', 'second', 'check'],
      [
        ['lead', 'first'],
        ['first', 'audit'],
        ['lead', 'second'],
        ['second', 'check'],
      ],
    );
    for (const edge of tree.relations) edge.kind = 'spawn';
    const before = layoutRunAgents(tree);
    const graph: RunAgentGraph = {
      nodes: tree.nodes,
      relations: [
        ...tree.relations,
        ...(
          [
            ['audit', 'lead'],
            ['audit', 'second'],
            ['check', 'lead'],
            ['check', 'audit'],
            ['second', 'audit'],
            ['first', 'check'],
            ['lead', 'audit'],
            ['check', 'second'],
          ] as const
        ).map(([source, target]) => ({
          ...relation(source, target),
          id: `message-${source}-${target}`,
          kind: 'message' as const,
        })),
      ],
    };
    const placed = layoutRunAgents(graph, before);
    expect(touching(placed)).toEqual([]);
    for (const { source, target } of tree.relations)
      expect(placed.get(target)?.y).toBeGreaterThan(
        required(placed, source).y + TILE.halfHeight * 2,
      );
    expect(placed).toEqual(before);
    expect(collisions(graph, placed)).toEqual([]);
    expectReadableLabels(graph, placed);
  });

  it('keeps the original work in place when the callers share an advisor below their work', () => {
    const before = graphOf(
      ['main'],
      ['fees', 'zones'],
      [
        ['main', 'fees'],
        ['main', 'zones'],
      ],
    );
    const original = layoutRunAgents(before);
    const after: RunAgentGraph = {
      nodes: [...before.nodes, { ...node('expert'), sessionAdvisor: true }],
      relations: [
        ...before.relations,
        ...before.nodes.map((n) => ({
          ...relation(n.id, 'expert'),
          kind: 'advice' as const,
        })),
      ],
    };
    const placed = layoutRunAgents(after, original);
    for (const [id, at] of original) expect(placed.get(id)).toEqual(at);
    const lead = required(placed, 'main');
    const advisor = required(placed, 'expert');
    expect(advisor.x).toBe(lead.x);
    for (const id of ['fees', 'zones']) {
      const at = required(placed, id);
      expect(at.y).toBeGreaterThan(lead.y + TILE.halfHeight * 2);
      expect(at.y).toBeLessThan(advisor.y - TILE.halfHeight * 2);
      expect(Math.abs(at.x - lead.x)).toBeGreaterThan(TILE.halfWidth);
    }
    expect(required(placed, 'fees').y).toBe(required(placed, 'zones').y);
    expect(required(placed, 'fees').x).toBeLessThan(lead.x);
    expect(required(placed, 'zones').x).toBeGreaterThan(lead.x);
    expect(touching(placed)).toEqual([]);
    const fromAdvice = layoutRunAgents(
      after,
      layoutRunAgents({
        nodes: after.nodes.filter((n) => n.id === 'expert' || n.lead),
        relations: after.relations.filter((r) => r.target === 'expert' && r.source === 'main'),
      }),
    );
    expect(fromAdvice).toEqual(placed);
  });
  const cases: [string, RunAgentGraph][] = [
    [
      'two leads with a helper and a responder each',
      graphOf(
        ['research', 'write'],
        ['helper', 'responder'],
        [
          ['research', 'helper'],
          ['helper', 'research'],
          ['research', 'write'],
          ['write', 'responder'],
          ['responder', 'write'],
        ],
      ),
    ],
    [
      'a lead and eight delegates',
      graphOf(
        ['lead'],
        Array.from({ length: 8 }, (_, i) => `w${i}`),
        Array.from({ length: 8 }, (_, i) => ['lead', `w${i}`] as [string, string]),
      ),
    ],
    [
      'a lead, five delegates and their fifteen helpers',
      graphOf(
        ['lead'],
        Array.from({ length: 5 }, (_, i) => [
          `w${i}`,
          ...Array.from({ length: 3 }, (_, j) => `h${i}${j}`),
        ]).flat(),
        Array.from({ length: 5 }, (_, i) => [
          ['lead', `w${i}`] as [string, string],
          [`w${i}`, 'lead'] as [string, string],
          ...Array.from({ length: 3 }, (_, j) => [`w${i}`, `h${i}${j}`] as [string, string]),
        ]).flat(),
      ),
    ],
  ];

  it.each(cases)(
    '%s: no line crosses a card and every arrow is visible, and no tiles touch',
    (_, graph) => {
      const positions = layoutRunAgents(graph);
      expect(positions.size).toBe(graph.nodes.length);
      expect(collisions(graph, positions)).toEqual([]);
      expect(touching(positions)).toEqual([]);
    },
  );

  it('turns every line out of a lead once: its agents share neither its row nor its column', () => {
    const graph = cases[1]?.[1] as RunAgentGraph;
    const positions = layoutRunAgents(graph);
    const lead = positions.get('lead') as AgentGraphPosition;
    for (const [id, at] of positions) {
      if (id === 'lead') continue;
      expect(at.x).not.toBe(lead.x);
      expect(at.y).not.toBe(lead.y);
    }
    for (const { route } of routes(graph, positions)) expect(route.d).toMatch(/Q/);
  });

  it('keeps a growing run clear: agents that arrive later take free places', () => {
    const first = graphOf(
      ['lead'],
      ['a', 'b'],
      [
        ['lead', 'a'],
        ['lead', 'b'],
      ],
    );
    const before = layoutRunAgents(first);
    const grown = graphOf(
      ['lead'],
      ['a', 'b', 'c', 'd'],
      [
        ['lead', 'a'],
        ['lead', 'b'],
        ['lead', 'c'],
        ['b', 'd'],
      ],
    );
    const after = layoutRunAgents(grown, before);
    for (const id of ['lead', 'a', 'b']) expect(after.get(id)).toEqual(before.get(id));
    expect(collisions(grown, after)).toEqual([]);
    expect(touching(after)).toEqual([]);
  });
});

/** A lead that delegates to every agent, a chain through them, and a skip four back. */
function busyRun(count: number): RunAgentGraph {
  const agents = Array.from({ length: count }, (_, i) => `a${i}`);
  const back = (step: number) =>
    agents.slice(step).map((id, i) => [agents[i] as string, id] as [string, string]);
  return graphOf(['lead'], agents, [
    ...agents.map((id) => ['lead', id] as [string, string]),
    ...back(1),
    ...back(4),
  ]);
}

describe('a busy run lays out with bounded work', () => {
  const laid = new Map<number, { positions: Map<string, AgentGraphPosition>; work: LayoutWork }>();
  const layout = (count: number) => {
    const known = laid.get(count);
    if (known) return known;
    const work: LayoutWork = { evaluations: 0 };
    const result = { positions: layoutRunAgents(busyRun(count), new Map(), work), work };
    laid.set(count, result);
    return result;
  };

  // Places weighed, counted rather than timed so the bound holds on any machine.
  it.each([
    [20, 16_000],
    [40, 30_000],
    [80, 60_000],
    [150, 100_000],
  ])('%i agents weigh at most %i places', (count, most) => {
    const { positions, work } = layout(count);
    expect(positions.size).toBe(count + 1);
    expect(work.evaluations).toBeGreaterThan(0);
    expect(work.evaluations).toBeLessThanOrEqual(most);
  });

  it.each([40, 80])(
    '%i agents: no line crosses another agent, no tiles touch, lead lines elbow',
    (count) => {
      const { positions } = layout(count);
      expect(collisions(busyRun(count), positions)).toEqual([]);
      expect(touching(positions)).toEqual([]);
      const lead = positions.get('lead') as AgentGraphPosition;
      for (const [id, at] of positions) {
        if (id === 'lead') continue;
        expect(at.x).not.toBe(lead.x);
        expect(at.y).not.toBe(lead.y);
      }
    },
  );

  it('lays the same run out the same way every time', () => {
    expect(layoutRunAgents(busyRun(40))).toEqual(layout(40).positions);
  });

  it('past its work limit, the agents left take clear places off the lead lines', () => {
    const work: LayoutWork = { evaluations: 0, limit: 1_000 };
    const positions = layoutRunAgents(busyRun(40), new Map(), work);
    expect(positions.size).toBe(41);
    expect(work.evaluations).toBeGreaterThan(0);
    expect(work.evaluations).toBeLessThanOrEqual(1_000);
    expect(touching(positions)).toEqual([]);
    const lead = positions.get('lead') as AgentGraphPosition;
    for (const [id, at] of positions) {
      if (id === 'lead') continue;
      expect(at.x).not.toBe(lead.x);
      expect(at.y).not.toBe(lead.y);
    }
  });
});

describe('observed agent layout', () => {
  it('places connected agents together rather than using the authoring graph', () => {
    const graph: RunAgentGraph = {
      nodes: [node('root', true), node('helper'), node('unrelated')],
      relations: [relation('root', 'helper')],
    };
    const positions = layoutRunAgents(graph);
    const root = positions.get('root');
    const helper = positions.get('helper');
    const unrelated = positions.get('unrelated');
    expect(root && helper && unrelated).toBeTruthy();
    if (!root || !helper || !unrelated) throw new Error('Missing agent position');
    expect(distance(root, helper)).toBeLessThan(distance(root, unrelated));
  });

  it('preserves existing positions when statuses change and a connected agent arrives', () => {
    const initial: RunAgentGraph = {
      nodes: [node('root', true), node('helper')],
      relations: [relation('root', 'helper')],
    };
    const positions = layoutRunAgents(initial);
    const next: RunAgentGraph = {
      nodes: [
        {
          ...node('root', true),
          summary: { status: 'active', previousFailures: 0 },
        },
        node('helper'),
        node('newcomer'),
      ],
      relations: [...initial.relations, relation('helper', 'newcomer')],
    };
    const updated = layoutRunAgents(next, positions);
    expect(updated.get('root')).toEqual(positions.get('root'));
    expect(updated.get('helper')).toEqual(positions.get('helper'));
    const newcomer = updated.get('newcomer');
    expect(newcomer).toBeDefined();
    expect([...positions.values()]).not.toContainEqual(newcomer);
  });
});
