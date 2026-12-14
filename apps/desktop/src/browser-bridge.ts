// The browser tab's bridge between the studio and the desktop main process
// (docs/specs/features/browser-tab.md). `window.corralDesktop.browser` (preload.cjs) has this
// shape; main validates every argument again. Types only: the studio may import them.

import type { PreviewControlState } from '../../../packages/contracts/src/preview-control.ts';
import type { ProofAuthSelection } from '../../../packages/contracts/src/proof-auth.ts';
import type { AnnotationMaterial } from './annotate-bridge.ts';
import type {
  CertificateReason,
  LoadFailureKind,
  PageChord,
  SitePermission,
} from './browser-policy.ts';
import type { PreviewCapture } from './preview-capture.ts';

export type { CertificateReason, LoadFailureKind, PageChord, SitePermission };

/** A rectangle of the tab body in the host page's CSS pixels; main applies the app zoom. */
export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * What the page area shows. `live` is a page view (also while it loads); the others are drawn
 * by the host in the page area, where main keeps the view hidden.
 */
export type BrowserPage = 'none' | 'live' | 'failed' | 'closed-itself' | 'ended';

export interface BrowserFailure {
  kind: LoadFailureKind | 'crashed';
  /** Chromium's net error code; 0 for a crash. */
  code: number;
  /** Set for a main-frame certificate error. */
  certificate: {
    reason: CertificateReason;
    /** Present only for localhost, 127.0.0.1 and ::1: "그래도 열기" sends it back. */
    challengeId: string | null;
  } | null;
}

export interface BrowserTabState {
  tabId: string;
  kind: 'page' | 'preview';
  control?: PreviewControlState;
  page: BrowserPage;
  /**
   * The current or last address. An ordinary page's in full; a preview page's as origin and
   * path, without the lease's private path or query.
   */
  url: string | null;
  title: string | null;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  failure: BrowserFailure | null;
  /** A preview page's latest blocked move off the lease; `url` is null when not http(s). */
  blocked: { url: string | null } | null;
  /** Whether the page had keyboard focus (kept as it was when the page closed itself). */
  pageFocused: boolean;
}

export interface BrowserDownload {
  downloadId: string;
  /** The tab whose head shows it; null when that tab is gone (it carries on without a line). */
  tabId: string | null;
  name: string;
  /**
   * `interrupted` is not final: a download that stopped partway can go back to `progressing`
   * when Chromium resumes it. `completed` and `cancelled` are final. No reason is known
   * (Electron 44.4.5 gives none), so the line says it was interrupted.
   */
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  receivedBytes: number;
  totalBytes: number;
}

export type BrowserEvent =
  | { type: 'state'; state: BrowserTabState }
  /** A page opened a new window: add this tab at the strip's end and select it. */
  | { type: 'popup'; tabId: string; openerTabId: string; projectId: string }
  /** A page-opened tab's page closed (itself or by its opener): remove the tab. */
  | { type: 'popup-closed'; tabId: string }
  /**
   * "새 탭에서 링크 열기" from the page's menu (not a pop-up: the page opened nothing). Add a
   * browser tab right beside `tabId` in the same conversation, then `navigate(newTabId,
   * projectId, url)`: the same project storage, no link to the page. `url` is http(s), without
   * credentials.
   */
  | { type: 'open-link'; tabId: string; projectId: string; url: string }
  /** Shift+Escape in the page: focus is back in the host; move it to the address field. */
  | { type: 'leave'; tabId: string }
  /** An app shortcut pressed in the page; focus is back in the host. */
  | { type: 'find-open' | 'find-reset'; tabId: string }
  | { type: 'find-result'; tabId: string; active: number; matches: number }
  | { type: 'shortcut'; tabId: string; id: string; digit?: number }
  /**
   * Ask on the line below the head. A second `permission` with a `requestId` already shown
   * replaces that line's permissions (another line answered some of them).
   */
  | {
      type: 'permission';
      tabId: string;
      requestId: string;
      /** The requesting site's origin. */
      origin: string;
      permissions: SitePermission[];
    }
  /** The ask is over (answered, or refused because the tab closed or moved on): drop its line. */
  | { type: 'permission-ended'; tabId: string; requestId: string }
  | { type: 'login'; tabId: string; requestId: string; origin: string }
  | { type: 'login-ended'; tabId: string; requestId: string }
  | { type: 'download'; download: BrowserDownload }
  /**
   * The annotation mode is on or off over this tab's page (browser-annotate.md). Main ends it
   * itself when the page stops showing: hidden (`place` null), failed, closed itself, crashed,
   * its lease ended, unloaded or closed.
   */
  | { type: 'annotate'; tabId: string; on: boolean }
  /**
   * The overlay's note to send ("보내기") or add ("담기"), re-checked and with its screenshot.
   * A retry identifies the original command without sending fresh material.
   * Run the composer's path and answer with `answerAnnotate(tabId, submitId, outcome)`; the
   * outcome goes to the overlay as given. `extra` is the overlay's, passed through unread.
   */
  | ({
      type: 'annotate-submit';
      tabId: string;
      submitId: string;
      noteId: string;
    } & (
      | { intent: 'send' | 'add'; material: AnnotationMaterial; extra: unknown }
      | { intent: 'retry' }
    ))
  /**
   * That submit's overlay stopped waiting: Escape while adding, the note closing, or the mode
   * ending. Stop an add; a send already on the composer's path goes on, and the app page says
   * its result itself (features/browser-annotate.md 바로 보내기).
   */
  | { type: 'annotate-cancel'; tabId: string; submitId: string }
  /** A message from the overlay (the collect switch, …), passed through unread. */
  | { type: 'annotate-message'; tabId: string; message: unknown };

export interface BrowserStill {
  stillId: string;
  /** PNG; memory only, never stored or sent anywhere else. */
  dataUrl: string;
  width: number;
  height: number;
  /**
   * While the annotation mode is on: the overlay's picture (transparent PNG, the page area's
   * place and size), to paint over the page's (browser-annotate.md 계약: 겹침의 그림). Null when
   * the mode is off. Memory only, like the page's.
   */
  overlay: { dataUrl: string; width: number; height: number } | null;
}

export interface BrowserBridge {
  saveProofAuth?(
    tabId: string,
    selection: ProofAuthSelection,
    expectedEpoch?: number,
  ): Promise<void>;
  previewControlStatus?(tabId: string): Promise<PreviewControlState | null>;
  previewControl?(
    tabId: string,
    action: 'take' | 'release',
    expectedEpoch: number,
  ): Promise<PreviewControlState>;
  /** Opens an address in an ordinary page tab, making its view on first use. */
  navigate(
    tabId: string,
    projectId: string,
    address: string,
  ): Promise<{ ok: true } | { ok: false; reason: 'unsupported-address' }>;
  /** Opens a ready preview lease in a preview tab. */
  openPreview(tabId: string, sessionId: string, leaseId: string): Promise<void>;
  /** Where the tab body is; null hides the view. */
  place(tabId: string, rect: BrowserRect | null): Promise<void>;
  /** The person closed the tab: its page unloads, its own downloads are cancelled. */
  close(tabId: string): Promise<void>;
  /** The conversation was left: the page unloads, downloads carry on. */
  unload(tabId: string): Promise<void>;
  /**
   * An ordinary tab back to an empty new tab (the certificate page's "돌아가기" with no history):
   * its page goes, with its address, title and history; its kind, project storage, place and
   * download lines stay. Asks and sign-ins end refused. Rejects on a preview tab.
   */
  reset(tabId: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  stop(tabId: string): Promise<void>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  /** "다시 열기" after the page closed itself: the last address in a new page. */
  reopen(tabId: string): Promise<void>;
  find(tabId: string, query: string, step: 'new' | 'next' | 'previous'): Promise<void>;
  stopFind(tabId: string): Promise<void>;
  screenshot(tabId: string): Promise<Uint8Array>;
  zoom(tabId: string, zoom: 'in' | 'out' | 'reset'): Promise<void>;
  /** Moves keyboard focus into the page. */
  focus(tabId: string): Promise<void>;
  /** Step 1 of the still-image swap: a picture of the live view, which stays live. */
  still(tabId: string): Promise<BrowserStill | null>;
  /**
   * Step 2, once the picture is painted: hides the live view (and the annotation overlay, which
   * takes no input meanwhile). False if a newer step won.
   */
  freeze(tabId: string, stillId: string): Promise<boolean>;
  /** Shows the live view again, and the overlay as it was (its note, cursor and style view). */
  thaw(tabId: string): Promise<void>;
  answerPermission(tabId: string, requestId: string, allow: boolean): Promise<void>;
  sitePermissions(
    projectId: string,
    origin: string,
  ): Promise<{ permission: SitePermission; allow: boolean }[]>;
  forgetPermission(projectId: string, origin: string, permission: SitePermission): Promise<void>;
  /** Null cancels: the site's 401 page shows. Nothing is stored. */
  answerLogin(
    tabId: string,
    requestId: string,
    credentials: { username: string; password: string } | null,
  ): Promise<void>;
  /** "그래도 열기" for a loopback certificate; false when that error is no longer current. */
  proceedCertificate(tabId: string, challengeId: string): Promise<boolean>;
  downloads(tabId: string): Promise<BrowserDownload[]>;
  cancelDownload(downloadId: string): Promise<void>;
  showDownload(downloadId: string): Promise<void>;
  /** Opens the preview tab's latest blocked address in the system browser. */
  openBlocked(tabId: string): Promise<boolean>;
  /** Clears the project's browser storage, sign-ins and permission answers; reloads its pages. */
  clearProjectData(projectId: string): Promise<void>;
  /** The project was removed from Corral: its tabs close and its browser storage goes. */
  removeProject(projectId: string): Promise<void>;
  /**
   * The app shortcuts to take from pages, as `effectiveShortcuts()` gives them (id → chord, the
   * person's rebindings included). Chords without Mod stay with the page.
   */
  setShortcuts(
    bindings: Partial<
      Record<string, { key: string; mod?: boolean; shift?: boolean; alt?: boolean }>
    >,
  ): Promise<void>;
  /**
   * Turns the annotation mode on or off over the tab's page. On: true when the overlay is up,
   * false when the tab shows no live page (no page, failed, closed itself, ended).
   */
  annotate(tabId: string, on: boolean): Promise<boolean>;
  /** The overlay's context (locale, theme, send key, collect, limits, markers): JSON, 64 KiB. */
  annotateContext(tabId: string, context: unknown): Promise<void>;
  /** The answer to an `annotate-submit`: JSON, at most 16 KiB; a late or unknown one is dropped. */
  answerAnnotate(tabId: string, submitId: string, outcome: unknown): Promise<void>;
  /** Element capture on a preview tab (workbench.md "미리보기 요소 피드백"). */
  capturePreview(
    tabId: string,
    options: { screenshot: boolean; console: boolean },
  ): Promise<PreviewCapture>;
  cancelPreviewCapture(tabId: string): Promise<void>;
  onEvent(callback: (event: BrowserEvent) => void): () => void;
}
