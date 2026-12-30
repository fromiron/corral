import { Button, cn, Kbd, Select, shape } from '@corral/react/components';
import { FolderOpen } from '@corral/react/icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import type { BrowserBridge } from '../../desktop/src/browser-bridge.ts';
import type { CliPathReceipt } from '../../desktop/src/cli-path.ts';
import type { DesktopDiagnosticsBridge } from '../../desktop/src/diagnostics-bridge.ts';
import type { EditorBridge } from '../../desktop/src/editor-bridge.ts';
import type { DesktopNotificationTarget } from './workbench/notifications.ts';
import { useSettingsRowTarget } from './workbench/settingsRowTarget.ts';

interface DesktopInfo {
  version: string;
  platform: string;
  /** The system draws the window buttons over the top bar. */
  overlay: boolean;
  status: 'starting' | 'ready' | 'failed';
  gitAvailable: boolean;
  workspace: string;
  node: string;
  updates: boolean;
  cliPath?: CliPathReceipt | null;
}
interface PreviewBridge {
  openInteractiveCanvas?(id: string): Promise<{ inertFallback: boolean }>;
  openPreview(sessionId: string, leaseId: string): Promise<void>;
  capturePreview?(
    sessionId: string,
    leaseId: string,
    options: { screenshot: boolean; console: boolean },
  ): Promise<unknown>;
  cancelPreviewCapture?(sessionId: string, leaseId: string): Promise<void>;
}
interface DesktopBridge extends PreviewBridge {
  info(): Promise<DesktopInfo>;
  window(action: 'minimize' | 'maximize' | 'close'): Promise<void>;
  pickFolder(): Promise<string | null>;
  droppedFolderPath(file: File): string | null;
  openWorkspace(): Promise<void>;
  reopenWorkspace(): Promise<void>;
  notices(): Promise<{ name: string; text: string }[]>;
  setCliPath(action: 'install' | 'remove'): Promise<CliPathReceipt>;
  shortcuts(
    bindings: Partial<
      Record<string, { key: string; mod?: boolean; shift?: boolean; alt?: boolean }>
    >,
    views?: readonly string[],
  ): Promise<void>;
  revealWorkspace(): Promise<void>;
  openExternal(url: string): Promise<void>;
  retry(): Promise<void>;
  theme(dark: boolean): Promise<void>;
  /** Native menus and dialogs follow the app's language (#84); absent in older shells. */
  locale?(value: 'en' | 'ko'): Promise<void>;
  notify(title: string, body: string, target?: DesktopNotificationTarget): Promise<boolean>;
  onNotification?(callback: (target: DesktopNotificationTarget) => void): () => void;
  badge(count: number): Promise<void>;
  /** Menu commands by name; returns the unsubscribe function. */
  onCommand(callback: (id: string) => void): () => void;
  onQuitShortcut?(callback: (hint: { state: 'down' | 'up' }) => void): () => void;
  /** The session panel's browser tab (features/browser-tab.md); absent in older shells. */
  browser?: BrowserBridge;
  editors?: EditorBridge;
  diagnostics?: DesktopDiagnosticsBridge;
}
declare global {
  interface Window {
    corralDesktop?: DesktopBridge;
  }
}
export const desktop = typeof window === 'undefined' ? undefined : window.corralDesktop;
export const previewDesktop = typeof window === 'undefined' ? undefined : window.corralDesktop;

export function ReopenWorkspaceButton() {
  const t = useTranslations('Studio');
  const [failed, setFailed] = useState(false);
  const bridge = window.corralDesktop;
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          if (!bridge) return window.location.reload();
          setFailed(false);
          void bridge.reopenWorkspace().catch(() => setFailed(true));
        }}
      >
        {t(bridge ? 'reopenWorkspace' : 'retryConnection')}
      </Button>
      {failed ? <p role="alert">{t('connectionFailed')}</p> : null}
    </>
  );
}

const QUIT_HINT_LINGER_MS = 1200;
let quitHintShown = false;
let quitHintTimer: ReturnType<typeof setTimeout> | undefined;
const quitHintListeners = new Set<() => void>();
let stopQuitHint: (() => void) | null = null;

function showQuitHint(next: boolean) {
  if (next === quitHintShown) return;
  quitHintShown = next;
  for (const listener of quitHintListeners) listener();
}

function subscribeQuitHint(listener: () => void) {
  quitHintListeners.add(listener);
  if (quitHintListeners.size === 1)
    stopQuitHint =
      desktop?.onQuitShortcut?.((hint) => {
        clearTimeout(quitHintTimer);
        if (hint.state === 'down') showQuitHint(true);
        else quitHintTimer = setTimeout(() => showQuitHint(false), QUIT_HINT_LINGER_MS);
      }) ?? null;
  return () => {
    quitHintListeners.delete(listener);
    if (quitHintListeners.size > 0) return;
    clearTimeout(quitHintTimer);
    stopQuitHint?.();
    stopQuitHint = null;
    quitHintShown = false;
  };
}

const readQuitHint = () => quitHintShown;

export function QuitHoldHint() {
  const shown = useSyncExternalStore(subscribeQuitHint, readQuitHint, readQuitHint);
  const t = useTranslations('Desktop');
  if (!shown) return null;
  const mac = /Mac/.test(navigator.platform);
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 top-12 z-50 flex justify-center"
    >
      <p
        className={cn(
          'inline-flex items-center gap-2 bg-foreground px-3 py-2 text-background text-body shadow-surface-4',
          shape.bg,
        )}
      >
        {t.rich('quitHold', {
          shortcut: mac ? '⌘Q' : 'Ctrl+Q',
          key: (chunks) => <Kbd tone="inverse">{chunks}</Kbd>,
        })}
      </p>
    </div>
  );
}

/**
 * Double-clicking the empty top bar maximizes or restores the window, as a system title bar
 * does. The system draws the window buttons themselves over the bar.
 */
export function onTopbarDoubleClick(event: { target: EventTarget; currentTarget: EventTarget }) {
  if (desktop && event.target === event.currentTarget) void desktop.window('maximize');
}

export function DesktopWorkspace() {
  const target = useSettingsRowTarget();
  const t = useTranslations('Desktop');
  const [error, setError] = useState<string | null>(null);
  if (!desktop) return null;
  const act = (operation: () => Promise<void>) => {
    setError(null);
    void operation().catch(() => setError(t('desktopUnavailable')));
  };
  return (
    <section {...target('app-workspace')} className="settings-row">
      <div>
        {/* The button names the action; the row names what it acts on. */}
        <h3>{t('appWorkspace')}</h3>
        <p>{t('switchWorkspaceHint')}</p>
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <Button variant="tertiary" onClick={() => act(() => desktop.openWorkspace())}>
        <FolderOpen />
        {t('openWorkspace')}
      </Button>
    </section>
  );
}

function shellWord(value: string, platform: string) {
  if (/^[\w@%+=:,./\\-]+$/.test(value)) return value;
  return platform.startsWith('win') ? `"${value}"` : `'${value.replaceAll("'", "'\\''")}'`;
}

export function DesktopAbout({ serverVersion }: { serverVersion?: string }) {
  const target = useSettingsRowTarget();
  const t = useTranslations('Desktop');
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [error, setError] = useState(false);
  const [notices, setNotices] = useState<Awaited<ReturnType<DesktopBridge['notices']>>>([]);
  const [noticeName, setNoticeName] = useState('');
  const [pathBusy, setPathBusy] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
  useEffect(() => {
    if (desktop) void desktop.info().then(setInfo, () => setError(true));
  }, []);
  const version = info
    ? `Corral ${info.version} · ${info.platform} · Node ${info.node}`
    : serverVersion
      ? serverVersion === '0.0.0'
        ? t('developmentBuild')
        : serverVersion
      : null;
  const reveal = () => {
    setError(false);
    void desktop?.revealWorkspace().catch(() => setError(true));
  };
  const path = info?.cliPath;
  const linked = path?.status === 'installed' || path?.status === 'shell_unsupported';
  const mcpCommand =
    info && path && linked
      ? `${shellWord(path.command, info.platform)} mcp --workspace ${shellWord(info.workspace, info.platform)}`
      : null;
  const changePath = async () => {
    if (!desktop || !info) return;
    setPathBusy(true);
    setError(false);
    try {
      const receipt = await desktop.setCliPath(linked ? 'remove' : 'install');
      setInfo({ ...info, cliPath: receipt });
    } catch {
      setError(true);
    } finally {
      setPathBusy(false);
    }
  };
  return (
    <>
      {version ? (
        <section {...target('version')} className="settings-row">
          <div>
            <h2>{t('version')}</h2>
            <p>{version}</p>
            {info && !info.updates ? <p>{t('manualUpdates')}</p> : null}
            {info && !info.gitAvailable ? (
              <p role="status" className="text-warning">
                {t('gitMissing')}
              </p>
            ) : null}
          </div>
          {info && desktop ? (
            <Button
              variant="tertiary"
              aria-expanded={Boolean(noticeName)}
              onClick={async () => {
                if (noticeName) return setNoticeName('');
                setError(false);
                try {
                  const list = notices.length ? notices : await desktop.notices();
                  setNotices(list);
                  setNoticeName(list[0]?.name ?? '');
                } catch {
                  setError(true);
                }
              }}
            >
              {t(noticeName ? 'hideNotices' : 'viewNotices')}
            </Button>
          ) : null}
        </section>
      ) : null}
      {noticeName ? (
        <section className="min-w-0">
          <Select
            label={t('noticeFile')}
            value={noticeName}
            options={notices.map(({ name }) => ({ value: name, label: name }))}
            onValueChange={setNoticeName}
          />
          <pre className="mt-3 whitespace-pre-wrap break-words text-body">
            {notices.find(({ name }) => name === noticeName)?.text}
          </pre>
        </section>
      ) : null}
      {path !== undefined ? (
        <section className="settings-row">
          <div>
            <h2>{t('cliCommand')}</h2>
            {path ? (
              <div role="status" className="break-all">
                {path.status === 'conflict' ? (
                  t('cliConflict', { path: path.command })
                ) : path.status === 'shell_unsupported' ? (
                  t('cliUnsupported', {
                    command: path.command,
                    target: path.target,
                    directory: path.manualDirectory ?? '',
                  })
                ) : (
                  <>
                    <p>
                      {t(path.status === 'installed' ? 'cliInstalled' : 'cliRemoved', {
                        command: path.command,
                        target: path.target,
                      })}
                    </p>
                    {path.source ? <p>{t('cliSource', { path: path.source })}</p> : null}
                    {path.pathChange ? (
                      <p>{t('cliPathChange', { path: path.pathChange })}</p>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>
          <Button variant="tertiary" disabled={pathBusy} onClick={changePath}>
            {t(linked ? 'removeFromPath' : 'addToPath')}
          </Button>
        </section>
      ) : null}
      {mcpCommand ? (
        <section className="settings-row">
          <div>
            <h2>{t('mcpServer')}</h2>
            <p className="break-all font-mono">{mcpCommand}</p>
          </div>
          <Button
            variant="tertiary"
            onClick={() =>
              void navigator.clipboard.writeText(mcpCommand).then(
                () => setMcpCopied(true),
                () => setError(true),
              )
            }
          >
            <span role="status">{t(mcpCopied ? 'mcpCopied' : 'copyMcp')}</span>
          </Button>
        </section>
      ) : null}
      {info ? (
        <section {...target('about-workspace')} className="settings-row">
          <div>
            <h2>{t('appWorkspace')}</h2>
            <p className="break-all">{info.workspace}</p>
          </div>
          <Button variant="tertiary" onClick={reveal}>
            {t('revealWorkspace')}
          </Button>
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {t('desktopUnavailable')}
        </p>
      ) : null}
    </>
  );
}
