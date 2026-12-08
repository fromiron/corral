import { linearCorral } from '@corral/testkit';

export function crew(nested = false) {
  const nodes = nested
    ? ['start', 'a1', 'a2', 'fast', 'slow', 'b', 'after']
    : ['start', 'a1', 'a2', 'b', 'after'];
  const d = linearCorral(nodes);
  for (const node of d.nodes)
    if (node.type === 'agent' && node.invocation !== 'observer')
      node.inputBindings = [{ kind: 'run_input', name: 'brief' }];
  for (const role of d.roles) role.allowedWorkTools = ['write_artifact', 'read_file', 'write_file'];
  d.nodes.push({
    id: 'gather',
    type: 'join',
    label: 'Gather',
    policy: 'all',
    branchWorktrees: 'isolated',
  });
  if (nested) d.nodes.push({ id: 'first', type: 'join', label: 'First', policy: 'any' });
  const edges = [
    ['start', 'a1'],
    ['start', 'b'],
    ['a1', 'a2'],
    ['b', 'gather'],
    ['gather', 'after'],
    ['after', 'output'],
    ...(nested
      ? [
          ['a2', 'slow'],
          ['a2', 'fast'],
          ['slow', 'first'],
          ['fast', 'first'],
          ['first', 'gather'],
        ]
      : [['a2', 'gather']]),
  ];
  d.controlEdges = edges.map(([source, target], i) => ({
    id: 'edge' + i,
    source: source!,
    target: target!,
    sourcePort: 'out',
    targetPort: 'in',
  }));
  return d;
}
