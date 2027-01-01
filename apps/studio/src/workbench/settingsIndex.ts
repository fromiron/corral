import { enMessages, koMessages } from '@corral/react';
import { shortcutSettingsLabels } from '../CommandPalette.tsx';
import { LOCAL_KEYS, SHORTCUTS } from '../shortcuts.ts';
import type { LibraryView, SettingsSection } from './navigation.ts';
import { settingsSectionTitle } from './SettingsNavigation.tsx';

type ShortcutLabelKey = {
  [K in keyof typeof enMessages.Shortcuts]: (typeof enMessages.Shortcuts)[K] extends string
    ? K
    : never;
}[keyof typeof enMessages.Shortcuts];

interface SettingRow {
  id: string;
  section: SettingsSection | LibraryView;
  labels: { en: string; ko: string };
  keywords: string;
}
interface Availability {
  desktop: boolean;
  server: boolean;
  project: boolean;
  serverVersion: boolean;
  models: boolean;
  tools: boolean;
}
function row(
  id: string,
  section: SettingsSection | LibraryView,
  label: (m: typeof enMessages) => string,
  keywords = '',
): SettingRow {
  return { id, section, labels: { en: label(enMessages), ko: label(koMessages) }, keywords };
}
export function findSettings(query: string, available: Availability): SettingRow[] {
  const normalize = (text: string) => text.normalize('NFKC').trim().toLowerCase();
  const search = normalize(query);
  if (!search) return [];
  const terms = search.split(/\s+/);
  const rows = [
    row(
      'theme',
      'general',
      (m) => m.Desktop.appearance,
      'colors appearance theme dark light system 테마 밝기 다크 라이트 색상',
    ),
    row('density', 'general', (m) => m.Preferences.density, 'compact spacing 간격 밀도'),
    row(
      'follow-up',
      'general',
      (m) => m.Desktop.followUp,
      'steer steering follow up queue next request 스티어링 추가 메시지 합류 새 요청 다음 요청 대기열',
    ),
    row('send-key', 'general', (m) => m.Desktop.sendKey, 'enter return composer 줄바꿈 보내기'),
    row(
      'run-completion-alerts',
      'general',
      (m) => m.RunNotifications.title,
      'finished failed notifications sound 성공 실패 소리 알림',
    ),
    row(
      'in-app-notifications',
      'general',
      (m) => m.InAppNotifications.title,
      'toast in app notifications needs you run completion 토스트 확인 필요 실행 완료 실패',
    ),
    row('language', 'general', (m) => m.Desktop.language, 'locale english korean 한국어 영어'),
    ...(available.server
      ? [
          row(
            'prompt-suggestions',
            'general',
            (m) => m.Desktop.promptSuggestions,
            'autocomplete next message prediction composer 자동완성 다음 메시지 추천 문장 예측',
          ),
          row(
            'auto-resume',
            'general',
            (m) => m.InterruptedWork.setting,
            'restart recovery interruption reconnect 재시작 복구 중단 이어가기 이어 가기',
          ),
          row('worktree-cleanup', 'general', (m) => m.WorktreeCleanup.automatic),
          ...(
            Object.keys(
              enMessages.WorktreeCleanup.card,
            ) as (keyof typeof enMessages.WorktreeCleanup.card)[]
          ).map((key) =>
            row(
              `cleanup:${key}`,
              'general',
              (m) => m.WorktreeCleanup.card[key],
              'automatic worktree cleanup 워크트리 자동 정리',
            ),
          ),
          row(
            'personal-permissions',
            'general',
            (m) => m.PermissionDefaults.personalTitle,
            'permissions access trust 권한 신뢰',
          ),
        ]
      : []),
    ...(available.desktop
      ? [
          row('notifications', 'general', (m) => m.Desktop.notifyOn, 'notifications 알림'),
          row(
            'app-workspace',
            'general',
            (m) => m.Desktop.appWorkspace,
            'switch workspace 작업공간',
          ),
          row(
            'crash-records',
            'about',
            (m) => m.CrashRecords.title,
            'crash diagnostics export 진단 저장 장애',
          ),
          row('about-workspace', 'about', (m) => m.Desktop.appWorkspace, 'folder 폴더'),
        ]
      : []),
    ...(available.serverVersion || available.desktop
      ? [row('version', 'about', (m) => m.Desktop.version, 'build 빌드')]
      : []),
    row('releases', 'about', (m) => m.Desktop.releases, 'update 업데이트'),
    ...(available.project
      ? [
          ...(available.server
            ? [
                row(
                  'reclaim',
                  'project',
                  (m) => m.WorktreeCleanup.candidates,
                  'worktree cleanup candidates 워크트리 회수 정리 후보',
                ),
                row(
                  'cleanup-history',
                  'project',
                  (m) => m.WorktreeCleanup.history,
                  'worktree cleanup receipts 워크트리 정리 기록',
                ),
                row(
                  'project-instructions',
                  'project',
                  (m) => m.ProjectInstructions.title,
                  'AGENTS.md CLAUDE.md project instructions trust Pi 지침 파일 신뢰',
                ),
                row(
                  'project-permissions',
                  'project',
                  (m) => m.PermissionDefaults.projectTitle,
                  'permissions access trust 권한 신뢰',
                ),
                row(
                  'schedule-list',
                  'project',
                  (m) => m.Schedules.new,
                  'schedule recurring cron 예약 반복',
                ),
              ]
            : []),
          row('folder', 'project', (m) => m.Files.pathLabel, 'repository path 저장소 경로'),
          row(
            'shared-config',
            'project',
            (m) => m.SharedConfig.title,
            'repository config 공유 설정',
          ),
          row(
            'pr-images',
            'project',
            (m) => m.PullRequestImages.title,
            'github screenshots 캡처 이미지',
          ),
          ...(available.tools
            ? [
                row(
                  'checks',
                  'project',
                  (m) => m.Files.checksHeading,
                  'registered checks 등록 검사',
                ),
                row('lsp', 'project', (m) => m.Harness.projectLsp, 'language servers 언어 서버'),
                row(
                  'preview-services',
                  'project',
                  (m) => m.BriefCapture.services,
                  'brief preview command capture 브리프 미리보기 명령 캡처',
                ),
                row(
                  'visual-scenarios',
                  'project',
                  (m) => m.BriefCapture.scenarios,
                  'brief screen comparison capture component 브리프 화면 비교 캡처 컴포넌트',
                ),
              ]
            : []),
        ]
      : []),
    ...(available.tools
      ? [
          row('harness-list', 'harness', (m) => m.Harness.newProfile, 'agent work style 하네스'),
          row('skill-create', 'skills', (m) => m.Resources.createSkill, 'skill 스킬'),
          row('skill-import', 'skills', (m) => m.Resources.importSkills, 'skill 스킬'),
          row('hook-list', 'hooks', (m) => m.Resources.add, 'hook extension 추가 확장'),
          ...(available.project
            ? [
                row('mcp-list', 'mcp', (m) => m.Resources.add, 'mcp server 도구 서버 추가'),
                row(
                  'default:project',
                  'project',
                  (m) => m.Harness.newConversations,
                  'harness default 기본 하네스',
                ),
              ]
            : []),
        ]
      : []),
    ...(['models', 'server', 'folder', 'localAi'] as const).map((id) =>
      row(`diagnostic:${id}`, 'about', (m) => m.Diagnostics.rows[id], 'diagnostics 진단'),
    ),
    ...(available.models
      ? [
          ...(['connections', 'localAi', 'images'] as const).map((id) =>
            row(`models:${id}`, 'models', (m) => m.Models.parts[id], 'models 모델'),
          ),
          row(
            'models:meetingJudge',
            'models',
            (m) => m.Models.parts.meetingJudge,
            'meeting selector classifier decisions embeddinggemma typesafe jev openrouter cloudflare 타입세이프 응답자 선정 자동 정리 판정 모델 판정 공급자 판정 전용 API 키',
          ),
          row('usage:limits', 'usage', (m) => m.WorkspaceUsage.limits, 'quota limits 한도 사용량'),
          row(
            'usage:requests',
            'usage',
            (m) => m.WorkspaceUsage.requestHistory,
            'request history cost 요청 기록 비용',
          ),
        ]
      : []),
    ...SHORTCUTS.filter((s) => available.desktop || s.web !== null).map((s) =>
      row(
        `shortcut:${s.id}`,
        'shortcuts',
        (m) => m.Shortcuts[shortcutSettingsLabels[s.id] as ShortcutLabelKey],
        'shortcut keyboard binding 단축키 키보드',
      ),
    ),
    ...[...LOCAL_KEYS.map((key) => key.id), 'helpKey' as const].map((id) =>
      row(`shortcut:${id}`, 'shortcuts', (m) => m.Shortcuts[id], 'shortcut keyboard 단축키 키보드'),
    ),
  ];
  return rows
    .map((item) => {
      const labels = [normalize(item.labels.en), normalize(item.labels.ko)];
      const fields = [
        ...labels,
        normalize(item.keywords),
        normalize(settingsSectionTitle(enMessages, item.section)),
        normalize(settingsSectionTitle(koMessages, item.section)),
      ];
      const rank = labels.includes(search)
        ? 3
        : labels.some((label) => label.startsWith(search))
          ? 2
          : 1;
      return {
        item,
        rank,
        matches: terms.every((term) => fields.some((field) => field.includes(term))),
      };
    })
    .filter((match) => match.matches)
    .sort((left, right) => right.rank - left.rank)
    .map((match) => match.item);
}
