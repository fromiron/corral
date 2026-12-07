import type { CorralDefinition } from '@corral/contracts';

type RouterNode = Extract<CorralDefinition['nodes'][number], { mode: 'router' }>;

export function routerModelProfile(definition: CorralDefinition, router: RouterNode): string {
  if (router.modelProfile) return router.modelProfile;
  const source = router.inputBindings.find((b) => b.kind === 'task_output')?.sourceNodeId;
  const agent = definition.nodes.find((n) => n.id === source);
  const role =
    agent?.type === 'agent' ? definition.roles.find((r) => r.id === agent.roleId) : undefined;
  return (role ?? definition.roles[0])?.modelProfile ?? '';
}

export function runModelProfiles(definition: CorralDefinition): string[] {
  return modelProfilesOf(definition, definition.roles);
}

export function piModelProfiles(definition: CorralDefinition): string[] {
  return modelProfilesOf(
    definition,
    definition.roles.filter((role) => !role.externalAgentId),
  );
}

function modelProfilesOf(definition: CorralDefinition, roles: CorralDefinition['roles']): string[] {
  return [
    ...new Set([
      ...roles.map((r) => r.modelProfile),
      ...definition.nodes.flatMap((n) =>
        n.type === 'decision' && n.mode === 'router' ? [routerModelProfile(definition, n)] : [],
      ),
      ...definition.nodes.flatMap((n) =>
        n.type === 'loop' && n.limitPolicy?.kind === 'upper_model'
          ? [n.limitPolicy.modelProfile]
          : [],
      ),
    ]),
  ];
}
