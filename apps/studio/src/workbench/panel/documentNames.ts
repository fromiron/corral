// The names of a conversation's 문서 tabs (features/session-panel.md 파일 탭과 트리 열): the file
// name, then the shortest distinguishing parent path, nearest first among ties. A copy and a
// source-folder file of one path keep one name; their marks tell them apart.
import type { PanelTab, TabKey } from './tabs.ts';
import { tabKey } from './tabs.ts';

type DocumentTab = Extract<PanelTab, { kind: 'document' }>;

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Match whole folders at any depth, so two tabs never use the same label from different levels.
 *  If the complete parent path occurs inside another, keep the complete path on the shorter one.
 */
function telling(path: string, others: readonly string[]): string | null {
  const own = path.split('/').slice(0, -1);
  const theirs = others.map((other) => `/${other}`);
  for (let length = 1; length <= own.length; length++) {
    for (let end = own.length; end >= length; end--) {
      const part = own.slice(end - length, end).join('/');
      if (theirs.every((other) => !other.includes(`/${part}/`))) return part;
    }
  }
  return own.join('/') || null;
}

/** Each 문서 tab's name, by its key, in the order the tabs are given. */
export function documentTabNames(tabs: readonly PanelTab[]): Map<TabKey, string> {
  const documents = tabs.filter((tab): tab is DocumentTab => tab.kind === 'document');
  const names = new Map<TabKey, string>();
  for (const tab of documents) {
    const name = fileName(tab.path);
    const others = [
      ...new Set(
        documents
          .filter((other) => other.path !== tab.path && fileName(other.path) === name)
          .map((other) => other.path),
      ),
    ];
    const folder = others.length ? telling(tab.path, others) : null;
    names.set(tabKey(tab), folder ? `${name} — ${folder}` : name);
  }
  return names;
}
