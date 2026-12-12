import type { GitHubWorkItem, GitHubWorkList, GitHubWorkSource } from '@corral/contracts';

export type Kind = GitHubWorkList['kind'];
export type Filters = {
  search: string;
  state: 'open' | 'closed';
  role: 'all' | 'mine' | 'assigned' | 'reviewRequested';
  sort: 'recent' | 'oldest' | 'comments' | 'changes';
  repository: string;
  label: string;
  checks: 'allChecks' | 'passed' | 'pending' | 'failed' | 'none';
  person: string;
};
export const initial: Filters = {
  search: '',
  state: 'open',
  role: 'all',
  sort: 'recent',
  repository: '',
  label: '',
  checks: 'allChecks',
  person: '',
};
export type View = { name: string; filters: Filters };
export type Row = { item: GitHubWorkItem; source: GitHubWorkSource };
export const group = (item: GitHubWorkItem) =>
  item.pull?.reviewRequested
    ? 'reviewRequested'
    : item.mine
      ? 'mine'
      : item.assigned && !item.pull
        ? 'assigned'
        : 'other';
export const keyOf = ({ item, source }: Row) => source.repository.toLowerCase() + '#' + item.number;

export function readViews(key: string): View[] {
  try {
    const views: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(views)) return [];
    return views.filter(
      ({ name, filters }) =>
        typeof name === 'string' &&
        filters &&
        Object.keys(initial).every((k) => typeof filters[k] === 'string') &&
        ['open', 'closed'].includes(filters.state) &&
        ['recent', 'oldest', 'comments', 'changes'].includes(filters.sort) &&
        ['all', 'mine', 'assigned', 'reviewRequested'].includes(filters.role) &&
        ['allChecks', 'passed', 'failed', 'pending', 'none'].includes(filters.checks),
    );
  } catch {
    return [];
  }
}

export function filterRows(rows: Row[], filters: Filters) {
  const words = (filters.search.toLowerCase().match(/label:"[^"]*"|\S+/g) ?? []).map((word) =>
    word.replace(/^label:"([^"]*)"$/, 'label:$1'),
  );
  const weight = (item: GitHubWorkItem) =>
    (item.pull?.additions ?? 0) + (item.pull?.deletions ?? 0);
  return rows
    .filter(({ item, source }) => {
      if (filters.repository && filters.repository !== source.repository) return false;
      if (
        (filters.role === 'mine' && !item.mine) ||
        (filters.role === 'assigned' && !item.assigned) ||
        (filters.role === 'reviewRequested' && !item.pull?.reviewRequested)
      )
        return false;
      if (filters.label && !item.labels.includes(filters.label)) return false;
      if (filters.checks !== 'allChecks' && filters.checks !== (item.pull?.checks ?? 'none'))
        return false;
      if (
        filters.person &&
        item.author !== filters.person &&
        !item.assignees.includes(filters.person)
      )
        return false;
      if (!words.length) return true;
      const any = [
        item.title,
        source.repository,
        item.author,
        ...item.assignees,
        ...item.labels,
        '#' + item.number,
      ]
        .join(' ')
        .toLowerCase();
      return words.every((word) => {
        if (word.startsWith('#')) return word === '#' + item.number;
        const colon = word.indexOf(':');
        if (colon > 0 && colon < word.length - 1) {
          const term = word.slice(colon + 1);
          switch (word.slice(0, colon)) {
            case 'label':
              return item.labels.some((v) => v.toLowerCase() === term);
            case 'repo':
              return source.repository.toLowerCase() === term;
            case 'author':
              return term === '@me' ? item.mine : item.author?.toLowerCase() === term;
            case 'assignee':
              return term === '@me'
                ? item.assigned
                : item.assignees.some((v) => v.toLowerCase() === term);
            case 'is':
              return term === 'draft' ? item.pull?.isDraft : term === item.state;
          }
        }
        return any.includes(word);
      });
    })
    .sort((a, b) => {
      const recent = Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt);
      if (filters.sort === 'oldest') return -recent;
      if (filters.sort === 'comments') return b.item.comments - a.item.comments || recent;
      if (filters.sort === 'changes') return weight(b.item) - weight(a.item) || recent;
      return recent;
    });
}

export function appendPage(current: GitHubWorkSource, next: GitHubWorkSource) {
  const numbers = new Map(current.items.map((item) => [item.number, item]));
  for (const item of next.items) numbers.set(item.number, item);
  return { ...next, items: [...numbers.values()] };
}
