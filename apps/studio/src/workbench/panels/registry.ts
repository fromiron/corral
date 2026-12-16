import {
  FileDiff,
  FileText,
  Folder,
  GitBranch,
  Globe,
  History,
  ListChecks,
  type LucideIcon,
  Monitor,
  ShieldCheck,
  Terminal,
  TriangleAlert,
  Users,
} from '@corral/react/icons';

// Every pane a session can show, defined once (#86): the URL `?panel=`, the panel, the command
// palette and the composer's `/` menu all read these lists, so a pane found in one is found in
// all of them under the same name.

/** The conversation is the absence of `?panel=`; every other pane has a URL. */
export const SESSION_PANELS = [
  'changes',
  'git',
  'files',
  'document',
  'pr',
  'graph',
  'artifacts',
  'plan',
  'checks',
  'problems',
  'run',
  'terminal',
  'tools',
  'preview',
  'browser',
] as const;
export type SessionPanel = (typeof SESSION_PANELS)[number];
/**
 * The panes opened by name (the palette's "{tab} 열기", the composer's `/` name). A document and
 * a team graph are opened with their file or team, never by name.
 */
export type NamedPanel = Exclude<SessionPanel, 'document' | 'graph' | 'pr'>;

/** What a person is doing when they open the pane; headings in pane lists (#70 IA-04/11). */
export type PaneGroup = 'develop' | 'verify' | 'run';
export interface PaneEntry {
  view: NamedPanel;
  group: PaneGroup;
  /** The composer's `/` name. */
  slash: string;
  icon: LucideIcon;
  /**
   * Other words people use for it, in every shipped language, so searching for what another
   * screen or an older label called it still finds it.
   */
  aliases: readonly string[];
}
export const PANE_CATALOG: readonly PaneEntry[] = [
  {
    view: 'files',
    group: 'develop',
    slash: 'files',
    icon: Folder,
    aliases: ['files', 'explorer', 'documents', 'editor', '파일', '탐색기', '문서', '편집'],
  },
  {
    view: 'changes',
    group: 'develop',
    slash: 'changes',
    icon: FileDiff,
    aliases: [
      'changes',
      'diff',
      'working copy',
      'paddock',
      'checkpoint',
      '변경',
      '사본',
      '체크포인트',
    ],
  },
  {
    view: 'git',
    group: 'develop',
    slash: 'git',
    icon: GitBranch,
    aliases: ['git', 'staged', 'unstaged', 'index', 'branch', '깃', '브랜치', '스테이징'],
  },
  {
    view: 'terminal',
    group: 'develop',
    slash: 'terminal',
    icon: Terminal,
    aliases: ['terminal', 'shell', 'console', 'pty', '터미널', '셸', '콘솔'],
  },
  {
    view: 'tools',
    group: 'develop',
    slash: 'tools',
    icon: ListChecks,
    aliases: [
      'tools',
      'tasks',
      'scripts',
      'dev server',
      'commands',
      'running',
      'process',
      '도구',
      '작업',
      '스크립트',
      '명령',
      '실행 중',
      '프로세스',
    ],
  },
  {
    view: 'preview',
    group: 'develop',
    slash: 'preview',
    icon: Monitor,
    aliases: ['preview', 'service', 'server', '미리보기', '서버'],
  },
  {
    view: 'browser',
    group: 'develop',
    slash: 'browser',
    icon: Globe,
    aliases: ['browser', 'web', 'page', 'website', 'url', '브라우저', '웹', '페이지', '주소'],
  },
  {
    view: 'checks',
    group: 'verify',
    slash: 'checks',
    icon: ShieldCheck,
    aliases: ['checks', 'verify', 'verification', 'tests', 'lint', '검사', '검증', '테스트'],
  },
  {
    view: 'problems',
    group: 'verify',
    slash: 'problems',
    icon: TriangleAlert,
    aliases: ['problems', 'errors', 'warnings', 'diagnostics', '문제', '오류', '경고'],
  },
  {
    view: 'artifacts',
    group: 'verify',
    slash: 'results',
    icon: FileText,
    aliases: ['results', 'artifacts', 'outputs', '결과', '산출물', '출력'],
  },
  {
    view: 'run',
    group: 'run',
    slash: 'run',
    icon: History,
    aliases: ['run', 'execution', 'progress', '실행', '진행'],
  },
  {
    view: 'plan',
    group: 'run',
    slash: 'plan',
    icon: Users,
    aliases: ['plan', 'crew plan', 'planning', '계획', '크루 계획', '플랜'],
  },
];

/** View references only; document, process and Run owners stay in their existing stores. */
export type PanelDescriptor =
  | {
      kind: 'chat' | 'files' | 'changes' | 'git' | 'artifacts' | 'checks' | 'problems' | 'review';
      projectId: string;
      sessionId: string;
    }
  | { kind: 'graph'; projectId: string; corralId: string }
  | { kind: 'run'; runId: string }
  | { kind: 'file-preview'; sessionId: string; path: string }
  | { kind: 'service-preview'; sessionId: string }
  | { kind: 'terminal'; sessionId: string; terminalId: string };

const namespaces = new WeakMap<object, number>();
let nextNamespace = 0;

/** Renderer view identity only. Persistent layouts must use stable host/project identity. */
export function panelKey(services: object, panel: PanelDescriptor): string {
  let namespace = namespaces.get(services);
  if (namespace === undefined) {
    namespace = ++nextNamespace;
    namespaces.set(services, namespace);
  }
  const key = (...target: string[]) => JSON.stringify([namespace, panel.kind, ...target]);
  switch (panel.kind) {
    case 'chat':
    case 'files':
    case 'changes':
    case 'git':
    case 'artifacts':
    case 'checks':
    case 'problems':
    case 'review':
      return key(panel.projectId, panel.sessionId);
    case 'graph':
      return key(panel.projectId, panel.corralId);
    case 'run':
      return key(panel.runId);
    case 'file-preview':
      return key(panel.sessionId, panel.path);
    case 'service-preview':
      return key(panel.sessionId);
    case 'terminal':
      return key(panel.sessionId, panel.terminalId);
  }
}
