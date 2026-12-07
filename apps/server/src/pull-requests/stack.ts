import type { PullRequestStack, PullRequestStackLayer } from '@corral/contracts';

export interface StackPr {
  number: number;
  url: string;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string | null;
  baseRefName: string;
}

export const STACK_LIMIT = 100;
export const STACK_FIELDS =
  'number,url,state,isDraft,title,headRefName,headRefOid,baseRefName,updatedAt,headRepositoryOwner,headRepository';

const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function headInRepository(item: unknown, repo: string) {
  const pr = item as {
    headRepositoryOwner?: { login?: unknown };
    headRepository?: { name?: unknown };
  };
  const [owner, name] = repo.toLowerCase().split('/');
  return (
    text(pr?.headRepositoryOwner?.login).toLowerCase() === owner &&
    text(pr?.headRepository?.name).toLowerCase() === name
  );
}

export function sameRepositoryOpen(listed: unknown, repo: string): StackPr[] | null {
  if (!Array.isArray(listed)) return null;
  return listed.flatMap((item: Record<string, unknown>) => {
    const headRefName = text(item?.headRefName);
    const baseRefName = text(item?.baseRefName);
    const oid = text(item?.headRefOid);
    if (
      item?.state !== 'OPEN' ||
      typeof item.number !== 'number' ||
      !text(item.url) ||
      !headRefName ||
      !baseRefName ||
      !headInRepository(item, repo)
    )
      return [];
    return [
      {
        number: item.number,
        url: text(item.url),
        isDraft: item.isDraft === true,
        headRefName,
        headRefOid: SHA.test(oid) ? oid : null,
        baseRefName,
      },
    ];
  });
}

type Status = PullRequestStack['status'];
type Layer = Omit<PullRequestStackLayer, 'session'>;
export type ResolvedStack = Omit<PullRequestStack, 'observedAt' | 'layers'> & { layers: Layer[] };

const layerOf = (pr: StackPr): Layer => ({
  branch: pr.headRefName,
  pr: { number: pr.number, url: pr.url, isDraft: pr.isDraft, headSha: pr.headRefOid },
  current: false,
  commits: null,
});

function group(prs: readonly StackPr[], key: (pr: StackPr) => string) {
  const groups = new Map<string, StackPr[]>();
  for (const pr of prs) groups.set(key(pr), [...(groups.get(key(pr)) ?? []), pr]);
  return groups;
}

export function resolveStack(input: {
  prs: readonly StackPr[];
  complete: boolean;
  defaultBranch: string;
  branch: string;
  pending: { base: string; commits: number | null } | null;
}): ResolvedStack | null {
  const { prs, defaultBranch, branch } = input;
  const byHead = group(prs, (pr) => pr.headRefName);
  const byBase = group(prs, (pr) => pr.baseRefName);
  const own = byHead.get(branch) ?? [];
  let status: Status | null = null;
  const mine = own[0];
  if (!mine && !(input.pending && byHead.has(input.pending.base))) return null;
  if (own.length > 1)
    return {
      status: 'forked',
      root: null,
      openBelow: true,
      openAbove: true,
      layers: [{ branch, pr: null, current: true, commits: null }],
      position: null,
      total: null,
    };
  const current: Layer = mine
    ? { ...layerOf(mine), current: true }
    : { branch, pr: null, current: true, commits: input.pending?.commits ?? null };

  const seen = new Set([branch]);
  const down: Layer[] = [];
  let root = mine ? mine.baseRefName : (input.pending?.base ?? defaultBranch);
  let fromPr = Boolean(mine);
  let openBelow = false;
  while (root !== defaultBranch) {
    if (fromPr && (byBase.get(root) ?? []).length !== 1) status ??= 'forked';
    const heads = byHead.get(root) ?? [];
    const [below] = heads;
    if (seen.has(root) || !below || heads.length > 1) {
      status ??= seen.has(root) ? 'cycle' : below ? 'forked' : 'broken';
      openBelow = true;
      break;
    }
    seen.add(root);
    down.unshift(layerOf(below));
    root = below.baseRefName;
    fromPr = true;
  }

  const up: Layer[] = [];
  let openAbove = false;
  for (let top = branch; ; ) {
    const children = byBase.get(top) ?? [];
    const [child] = children;
    if (!child) break;
    if (seen.has(child.headRefName)) status ??= 'cycle';
    if (children.length > 1 || (byHead.get(child.headRefName) ?? []).length > 1)
      status ??= 'forked';
    if (seen.has(child.headRefName) || children.length > 1) {
      openAbove = true;
      break;
    }
    seen.add(child.headRefName);
    up.push(layerOf(child));
    top = child.headRefName;
  }

  if (!input.complete && (status === null || status === 'broken')) {
    status = 'truncated';
    openAbove = true;
  }
  if (mine && !down.length && !up.length && status === null) return null;
  const linear = status === null;
  return {
    status: status ?? 'linear',
    root,
    openBelow,
    openAbove,
    layers: [...down, current, ...up],
    position: linear && mine ? down.length + 1 : null,
    total: linear && mine ? down.length + 1 + up.length : null,
  };
}
