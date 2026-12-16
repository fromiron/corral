type Ordered = { sessionId: string; projectId: string; updatedAt: string; pinned?: boolean };

/** The sidebar's order within a project: pinned first, then the most recently updated. */
export function bySidebarOrder(a: Ordered, b: Ordered): number {
  return (
    Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt)
  );
}

/** The session Mod+digit opens: the Nth of the current project in sidebar order. */
export function sessionJumpTarget<T extends Listed>(
  sessions: readonly T[],
  projectId: string | undefined,
  digit: number,
): T | undefined {
  if (!projectId) return undefined;
  const { pinned, folders } = projectSessions([{ projectId }], sessions);
  return (pinned[digit - 1] ?? folders[0]?.sessions[digit - 1 - pinned.length])?.session;
}

type Linked = Ordered & { parentSessionId?: string | null };
export interface SessionNode<T> {
  session: T;
  children: SessionNode<T>[];
}

const sessionPinned = (session: Ordered) => Boolean(session.pinned);

export function sessionTree<T extends Linked>(
  sessions: readonly T[],
  isPinned: (session: T) => boolean = sessionPinned,
): SessionNode<T>[] {
  const nodes = new Map(sessions.map((session) => [session.sessionId, { session, children: [] }]));
  const roots: SessionNode<T>[] = [];
  for (const node of nodes.values()) {
    const parent = node.session.parentSessionId
      ? nodes.get(node.session.parentSessionId)
      : undefined;
    (parent && parent !== node ? parent.children : roots).push(node);
  }
  const latest = new Map<SessionNode<T>, string>();
  const latestOf = (node: SessionNode<T>): string => {
    const known = latest.get(node);
    if (known) return known;
    latest.set(node, node.session.updatedAt);
    const value = node.children
      .map(latestOf)
      .reduce((a, b) => (b > a ? b : a), node.session.updatedAt);
    latest.set(node, value);
    return value;
  };
  const order = (list: SessionNode<T>[]) => {
    list.sort(
      (a, b) =>
        Number(isPinned(b.session)) - Number(isPinned(a.session)) ||
        latestOf(b).localeCompare(latestOf(a)),
    );
    for (const node of list) order(node.children);
  };
  order(roots);
  return roots;
}

export function familyOrder<T extends Linked>(
  sessions: readonly T[],
  isPinned?: (session: T) => boolean,
) {
  const out: { session: T; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (node: SessionNode<T>, depth: number) => {
    if (seen.has(node.session.sessionId)) return;
    seen.add(node.session.sessionId);
    out.push({ session: node.session, depth });
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const root of sessionTree(sessions, isPinned)) walk(root, 0);
  return out;
}

type Listed = Linked & { archivedAt?: string | null; triage?: { settled?: unknown } | null };

export function projectSessions<P extends { projectId: string }, T extends Listed>(
  projects: readonly P[],
  sessions: readonly T[],
  keepSettled?: (session: T) => boolean,
  isPinned: (session: T) => boolean = sessionPinned,
) {
  const available = new Set(projects.map((project) => project.projectId));
  const pinned: T[] = [];
  const pinnedProjects = new Set<string>();
  const groups = new Map<string, T[]>();
  for (const session of sessions) {
    if (
      session.archivedAt ||
      !available.has(session.projectId) ||
      (session.triage?.settled && !keepSettled?.(session))
    )
      continue;
    if (isPinned(session)) {
      pinned.push(session);
      pinnedProjects.add(session.projectId);
      continue;
    }
    const group = groups.get(session.projectId) ?? [];
    group.push(session);
    groups.set(session.projectId, group);
  }
  return {
    pinned: familyOrder(pinned, isPinned),
    folders: projects.map((project) => ({
      hasPins: pinnedProjects.has(project.projectId),
      project,
      sessions: familyOrder(groups.get(project.projectId) ?? []),
    })),
  };
}

export const PINNED_SECTION = ':pinned';
export const SIDEBAR_COLLAPSED = 'corral:sidebar-collapsed:v1';

export function sidebarSessionOrder<T extends Listed>(
  projects: readonly { projectId: string }[],
  sessions: readonly T[],
  collapsed: Readonly<Record<string, boolean>> | null | undefined,
): string[] {
  const { pinned, folders } = projectSessions(projects, sessions);
  return [
    ...(collapsed?.[PINNED_SECTION] === true ? [] : pinned.map(({ session }) => session.sessionId)),
    ...folders.flatMap((group) =>
      collapsed?.[group.project.projectId] === true
        ? []
        : group.sessions.map(({ session }) => session.sessionId),
    ),
  ];
}

export function sessionStepTarget(
  order: readonly string[],
  currentId: string | undefined,
  step: 1 | -1,
): string | undefined {
  const at = currentId === undefined ? -1 : order.indexOf(currentId);
  if (at < 0) return step > 0 ? order[0] : order.at(-1);
  if (order.length < 2) return undefined;
  return order[(at + step + order.length) % order.length];
}
