// The session panel's tabs (features/session-panel.md "탭", "\"+\" 목록"): what each kind is,
// which `panel` address value means which tab, and what can be opened now. Plain data only.
import { GitHubNumber, GitHubRepository } from '@corral/contracts';
import { panelRunId } from '../panelRun.ts';
import type { SessionPanel } from '../panels/registry.ts';

export type TabKind =
  | 'files'
  | 'pr'
  | 'document'
  | 'graph'
  | 'terminal'
  | 'changes'
  | 'run'
  | 'artifacts'
  | 'plan'
  | 'tools'
  | 'browser';

/** Where a document's file is: the project's source folder, or the conversation's Paddock. */
export type DocumentSource = 'original' | 'copy';

/** The Paddock a copy's document was read from: its binding and generation. */
export interface CopyIdentity {
  readonly bindingId: string;
  readonly generation: number;
}

/** The inner tab in front inside 작업: its tasks or its previews. */
export type ToolsView = 'tasks' | 'preview';

/** An ordinary page's address as memory keeps it: its http(s) origin and path, nothing else. */
export interface PageAt {
  readonly origin: string;
  readonly path: string;
}

/** A browser tab's ID: made when the tab opens, meaning nothing (features/browser-tab.md 계약). */
export const BROWSER_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * A tab of the panel. 파일, 변경, 결과 and 작업 are one per conversation; 문서 is one per file (its
 * source and relative path); 팀 그래프 is one per team; 실행 is one per run; 터미널 is one per
 * terminal, and a terminal's tab is in the panel or in the bottom dock, never both.
 */
export type PanelTab =
  | { readonly kind: 'files' | 'changes' | 'artifacts' | 'plan' }
  | {
      readonly kind: 'document';
      readonly source: DocumentSource;
      readonly path: string;
      /** A copy's document once its Paddock is known; restore drops it when that Paddock is gone. */
      readonly copy?: CopyIdentity | undefined;
    }
  | { readonly kind: 'pr'; readonly repository: string; readonly number: number }
  | { readonly kind: 'graph'; readonly corralId: string }
  | { readonly kind: 'run'; readonly runId: string }
  | { readonly kind: 'terminal'; readonly terminalId: string }
  /** `view`: the inner tab in front; null until something names one or the person picks. */
  | { readonly kind: 'tools'; readonly view: ToolsView | null }
  /**
   * One web page (features/browser-tab.md). `lease`: a preview page of that preview lease, fixed
   * when the tab opens; without it an ordinary page, whose last address is `at` (none yet in a
   * new tab).
   */
  | {
      readonly kind: 'browser';
      readonly browserId: string;
      readonly lease?: string | undefined;
      readonly at?: PageAt | undefined;
    };

/** A tab's identity in the strip: two tabs with the same key are the same tab. */
export type TabKey =
  | 'files'
  | 'changes'
  | 'artifacts'
  | 'plan'
  | 'tools'
  | `document:${DocumentSource}:${string}`
  | `pr:${string}#${number}`
  | `graph:${string}`
  | `run:${string}`
  | `terminal:${string}`
  | `browser:${string}`;

/** Every `panel` value names the tab that carries it ("탭" table). */
export const PANEL_TAB_OF: Readonly<Record<SessionPanel, TabKind | null>> = {
  files: 'files',
  document: 'document',
  graph: 'graph',
  pr: 'pr',
  terminal: 'terminal',
  // 작업 carries the previews until 미리보기 is a tab of its own: `preview` is its inner tab.
  tools: 'tools',
  preview: 'tools',
  changes: 'changes',
  git: 'changes',
  checks: 'changes',
  problems: 'changes',
  run: 'run',
  artifacts: 'artifacts',
  plan: 'plan',
  browser: 'browser',
};

/** What an opening way or an address asks for: a `panel` value and, for 실행, a run. */
export interface PanelTarget {
  readonly panel: SessionPanel;
  readonly repository?: string | undefined;
  readonly pr?: number | undefined;
  readonly run?: string | undefined;
  /** For 터미널: the terminal; without one the target names no tab. */
  readonly terminal?: string | undefined;
  /** For 문서: the file's relative path; without one the target names no tab. */
  readonly file?: string | undefined;
  /** For 문서: where the file is; the conversation's Paddock unless it says the source folder. */
  readonly source?: DocumentSource | undefined;
  /** For 팀 그래프: the team; without one the target names no tab. */
  readonly corral?: string | undefined;
  /** For 브라우저: the tab's ID; without it (and without `lease`) a new tab is asked for. */
  readonly browser?: string | undefined;
  /** For 브라우저: a preview lease to open, in its own tab or the one already open for it. */
  readonly lease?: string | undefined;
  readonly trace?: true | undefined;
  readonly followRun?: true | undefined;
}

/** What the conversation can open now, passed in with every event. */
export interface PanelContext {
  /** The work area holds the conversation's 560px and the panel's 360px. */
  readonly room: boolean;
  readonly linkedPr?: { repository: string; number: number } | null | undefined;
  readonly originRepository?: string | null | undefined;
  /** A project folder is connected to the conversation. */
  readonly folder: boolean;
  /**
   * The conversation's runs, oldest first (the last one is the newest), from a listing asked
   * after this entry; null until that listing has answered. Null is "nothing to list yet": it
   * never closes anything and never decides that the conversation has no run.
   */
  readonly runIds: readonly string[] | null;
  readonly currentRunId?: string | undefined;
  /** Server mode with a Paddock: a terminal can be opened (the "+" list's 터미널). */
  readonly paddock?: boolean | undefined;
  readonly plan?: boolean | undefined;
  /**
   * The conversation's terminals, oldest first, from a listing asked after this entry; null until
   * it answers, and null when it cannot be read (restored terminal tabs then stay).
   */
  readonly terminalIds?: readonly string[] | null | undefined;
  /**
   * The project's teams as the page read them on entry; null until then. Restored 팀 그래프 tabs
   * of a team it does not list are dropped once.
   */
  readonly corralIds?: readonly string[] | null | undefined;
  /**
   * The panel is wide (800px or more): the tree is a column beside the 문서 tabs, and 파일 is not
   * drawn in the strip while one is open (features/session-panel.md 파일 탭과 트리 열).
   */
  readonly wide?: boolean | undefined;
  /**
   * The `panel` value of the window or view now in front inside the 파일 and 변경 tabs
   * (`terminal`, `git`, …), so the address written for that tab names it.
   */
  readonly front?: PanelFronts | undefined;
  /**
   * The desktop app's browser tab is here (not web mode): the "+"
   * list ends with 브라우저 and `panel=browser` opens a tab.
   */
  readonly browser?: boolean | undefined;
  /** A fresh ID the frame made for this event, used if the event opens a new browser tab. */
  readonly newBrowserId?: string | undefined;
  /**
   * The conversation's ready preview leases, from a listing asked after this entry; null until it
   * answers, and null when it cannot be read (restored preview tabs then stay).
   */
  readonly leaseIds?: readonly string[] | null | undefined;
}

/** The window or view in front inside each tab that has them. */
export interface PanelFronts {
  readonly files?: SessionPanel | undefined;
  readonly changes?: SessionPanel | undefined;
}

/** The "+" list's items, in their order. */
export type PlusItem =
  | 'files'
  | 'terminal'
  | 'changes'
  | 'pr'
  | 'run-history'
  | 'artifacts'
  | 'plan'
  | 'tools'
  | 'browser';

export function tabKey(tab: PanelTab): TabKey {
  switch (tab.kind) {
    case 'run':
      return `run:${tab.runId}`;
    case 'terminal':
      return `terminal:${tab.terminalId}`;
    case 'document':
      return `document:${tab.source}:${tab.path}`;
    case 'pr':
      return `pr:${tab.repository.toLowerCase()}#${tab.number}`;
    case 'graph':
      return `graph:${tab.corralId}`;
    case 'browser':
      return `browser:${tab.browserId}`;
    default:
      return tab.kind;
  }
}

/** The `panel` value a tab writes when nothing inside it is in front; 작업 writes its inner tab. */
export function tabPanel(tab: PanelTab): SessionPanel {
  if (tab.kind === 'tools') return tab.view === 'preview' ? 'preview' : 'tools';
  return tab.kind;
}

/**
 * The tab a target opens. `panel=run` without `run` is the newest run's tab; with no run, or
 * before the run list is known, there is no tab (null). A named run is kept even when it is not
 * listed yet (a run just started): the run list's answer settles it (`panelRunId`).
 */
export function targetTab(
  target: PanelTarget,
  runIds: readonly string[] | null,
  currentRunId?: string,
): PanelTab | null {
  const kind = PANEL_TAB_OF[target.panel];
  if (kind === null) return null;
  if (kind === 'terminal')
    return target.terminal ? { kind: 'terminal', terminalId: target.terminal } : null;
  if (kind === 'document')
    return target.file
      ? { kind: 'document', source: target.source ?? 'copy', path: target.file }
      : null;
  if (kind === 'pr') return prTab(target.repository, target.pr);
  if (kind === 'graph') return target.corral ? { kind: 'graph', corralId: target.corral } : null;
  // A browser tab is named by its ID; a new tab or a lease's tab is the model's to resolve.
  if (kind === 'browser')
    return target.browser ? { kind: 'browser', browserId: target.browser } : null;
  // `panel=tools` leaves the inner tab as it is; `panel=preview` puts 미리보기 in front.
  if (kind === 'tools')
    return { kind: 'tools', view: target.panel === 'preview' ? 'preview' : null };
  if (kind !== 'run') return { kind };
  const current = target.followRun || !target.run ? currentRunId : undefined;
  const runId =
    current ??
    panelRunId(
      (runIds ?? []).map((id) => ({ runId: id })),
      target.run,
      false,
    );
  return runId ? { kind: 'run', runId } : null;
}

/** The "+" list: only what can be opened now, in order; run items once the run list is known. */
export function plusItems(
  ctx: Pick<PanelContext, 'folder' | 'runIds' | 'paddock' | 'browser' | 'plan' | 'linkedPr'>,
): PlusItem[] {
  const runs = (ctx.runIds?.length ?? 0) > 0;
  return [
    ...(ctx.folder ? (['files'] as const) : []),
    // Kept while a terminal cannot be made: its row is unavailable, not gone.
    ...(ctx.paddock ? (['terminal'] as const) : []),
    ...(ctx.folder ? (['changes'] as const) : []),
    ...(ctx.linkedPr ? (['pr'] as const) : []),
    ...(runs ? (['run-history', 'artifacts'] as const) : []),
    ...(ctx.plan ? (['plan'] as const) : []),
    ...(ctx.paddock ? (['tools'] as const) : []),
    ...(ctx.browser ? (['browser'] as const) : []),
  ];
}

/**
 * What choosing a "+" item opens; 실행 기록 is the newest run's tab. 터미널 is decided by the
 * page (a live terminal's tab where it is, or a new terminal), never here.
 */
export function plusTarget(
  item: Exclude<PlusItem, 'terminal'>,
  ctx: Pick<PanelContext, 'runIds' | 'linkedPr'>,
): PanelTarget {
  if (item === 'pr' && ctx.linkedPr)
    return { panel: 'pr', repository: ctx.linkedPr.repository, pr: ctx.linkedPr.number };
  if (item !== 'run-history') return { panel: item };
  const newest = ctx.runIds?.at(-1);
  return newest ? { panel: 'run', run: newest } : { panel: 'run' };
}

/** A relative path inside a folder: never absolute, never climbing out, never empty. */
export function relativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false;
  if (value.startsWith('/') || value.includes('\0')) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * What memory keeps of an ordinary page's address: its origin and path, without the query, the
 * fragment, a user name or a password. Null for anything but http(s).
 */
export function pageAt(url: string): PageAt | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return { origin: parsed.origin, path: parsed.pathname };
}

/** A remembered origin is one an http(s) address gives as its own origin. */
export function pageOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  return pageAt(value)?.origin === value;
}

export function prTab(
  repository: unknown,
  number: unknown,
): Extract<PanelTab, { kind: 'pr' }> | null {
  const repo = GitHubRepository.safeParse(repository);
  const id = GitHubNumber.safeParse(number);
  return repo.success && id.success && relativePath(repo.data)
    ? { kind: 'pr', repository: repo.data.toLowerCase(), number: id.data }
    : null;
}
