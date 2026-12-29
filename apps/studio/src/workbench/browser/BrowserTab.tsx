// A browser tab's body (features/browser-tab.md 머리, 불러오기와 오류): a one-line head (back,
// forward, reload or stop, the address field, ⋯) over the page's place. The page itself is the
// desktop's native view, laid over that place; what the place shows besides (an empty new tab, a
// page that could not open, one that closed itself, an ended preview) is drawn here.
import { ProofOrigin } from '@corral/contracts';
import {
  Badge,
  Button,
  Input,
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
  Tooltip,
} from '@corral/react/components';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  Ellipsis,
  RefreshCw,
  SquarePen,
  X,
} from '@corral/react/icons';
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslations } from 'use-intl';
import type { BrowserFailure, BrowserTabState } from '../../../../desktop/src/browser-bridge.ts';
import { desktop } from '../../desktop.tsx';
import { shortcutFor, shortcutLabel } from '../../shortcuts.ts';
import { useAnnotating, useBrowserAnnotateContext, useScreenshotComposer } from './annotate.tsx';
import { BlockedLine, DownloadLines, PermissionLines } from './BrowserLines.tsx';
import { ClearDataDialog, SitePermissionsDialog } from './BrowserMenuDialogs.tsx';
import {
  type BrowserTab as Tab,
  useBrowserPage,
  useBrowserTabsContext,
  usePageFind,
  useRejectedLink,
} from './browserTabs.tsx';
import { LoginDialog } from './LoginDialog.tsx';
import { focusPageWhenLive, PAGE_ON_SCREEN, PAGE_STILL } from './pageFocus.ts';
import { TestSignInDialog } from './TestSignInDialog.tsx';
import { usePageStill } from './usePageStill.ts';

const useBrowserT = () => useTranslations('Browser');
type Translate = ReturnType<typeof useBrowserT>;

/** 보기 폭 of a preview page: the view alone at that width, in the middle of the place. */
type ViewWidth = 'full' | 'tablet' | 'mobile';
const VIEW_WIDTHS: Record<Exclude<ViewWidth, 'full'>, number> = { tablet: 768, mobile: 390 };

/** Where the view lies in a place of that box: all of it, or the chosen width in its middle. */
function viewIn(
  box: { left: number; top: number; width: number; height: number },
  width: number | null,
) {
  const wide = width === null ? box.width : Math.min(width, box.width);
  return { x: box.left + (box.width - wide) / 2, y: box.top, width: wide, height: box.height };
}

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');

/**
 * The page's own keys pressed in its tab (머리 or the page's place): Mod+R reloads, Mod+= and
 * Mod+Shift+= zoom in, Mod+- out, Mod+0 back to the original size (features/browser-tab.md
 * 포커스와 키보드). Null for any other key.
 */
function pageKey(event: globalThis.KeyboardEvent): 'reload' | 'in' | 'out' | 'reset' | null {
  if (event.isComposing || event.altKey) return null;
  const mod = isMac() ? event.metaKey : event.ctrlKey;
  if (!mod || (isMac() ? event.ctrlKey : event.metaKey)) return null;
  const key = event.key.toLowerCase();
  if (key === 'r' && !event.shiftKey) return 'reload';
  if (key === '=' || key === '+') return 'in';
  if (key === '-' && !event.shiftKey) return 'out';
  if (key === '0' && !event.shiftKey) return 'reset';
  return null;
}

export function BrowserTab({ tab, visible }: { tab: Tab; visible: boolean }) {
  const t = useBrowserT();
  const tabs = useBrowserTabsContext();
  const annotate = useBrowserAnnotateContext();
  const annotating = useAnnotating(tab.browserId);
  const page = useBrowserPage(tab.browserId);
  const { registry: composer, port: screenshotPort } = useScreenshotComposer();
  const captureRequest = useRef(0);
  const [screenshot, setScreenshot] = useState<'idle' | 'pending' | 'done' | 'failed'>('idle');
  const takingScreenshot = useRef(false);
  const preview = Boolean(tab.lease);
  const address = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  // What the field shows: the page's address until the person edits it.
  const [draft, setDraft] = useState<string | null>(null);
  const [typedUnsupported, setUnsupported] = useState(false);
  const rejectedLink = useRejectedLink(tab.browserId);
  const unsupported = typedUnsupported || Boolean(rejectedLink);
  const shown =
    page?.page === 'none' ? '' : (page?.url ?? (tab.at ? `${tab.at.origin}${tab.at.path}` : ''));
  const hasPage = Boolean(page && page.page !== 'none');
  const live = page?.page === 'live';
  const hasDocument = live && Boolean(page.url);
  const control = page?.control;
  const [controlPending, setControlPending] = useState<'take' | 'release' | null>(null);
  const [controlError, setControlError] = useState(false);
  const canInteract = !control || (control.phase === 'human' && controlPending !== 'release');
  const controlBusy =
    controlPending !== null || control?.phase === 'taking' || control?.phase === 'releasing';
  // After 돌아가기 empties the tab, the field keeps the failed address, all of it chosen.
  const chooseAll = useRef(false);
  const [viewWidth, setViewWidth] = useState<ViewWidth>('full');
  const narrow = preview && viewWidth !== 'full' ? VIEW_WIDTHS[viewWidth] : null;
  // What ⋯ opened: the site's permissions (its origin), or the question before clearing data.
  const [permissionsOf, setPermissionsOf] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [loginFor, setLoginFor] = useState<{ origin: string; epoch?: number } | null>(null);

  // The address field takes the focus when asked (a new tab, Shift+Escape from the page).
  const find = usePageFind(tab.browserId);
  const findInput = useRef<HTMLInputElement>(null);
  const focusFind = find?.focus ?? 0;
  const lastAddressAsk = useRef(0);
  const asked = tabs?.pages.focusAsked(tab.browserId) ?? 0;
  useEffect(() => {
    if (asked > 0 && asked !== lastAddressAsk.current) address.current?.focus();
    else if (focusFind) {
      findInput.current?.focus();
      findInput.current?.select();
    }
    lastAddressAsk.current = asked;
  }, [asked, focusFind]);
  useLayoutEffect(() => {
    if (!chooseAll.current || draft === null) return;
    chooseAll.current = false;
    address.current?.focus();
    address.current?.select();
  }, [draft]);

  // The view lies over the page's place while the tab is on screen with a live page; otherwise
  // it is hidden (features/browser-tab.md 앱 화면과 겹칠 때).
  const bridge = tabs?.bridge;
  const placeView = useCallback(
    (box: DOMRect | null) => {
      void bridge?.place(tab.browserId, box ? viewIn(box, narrow) : null).catch(() => {});
    },
    [bridge, tab.browserId, narrow],
  );
  const { picture, still } = usePageStill(bridge, tab.browserId, visible && live, area, placeView);

  // A page's new tab gives its page the focus once that page is live on screen.
  const pages = tabs?.pages;
  useEffect(() => {
    if (bridge && pages && visible && live && pages.takePageFocus(tab.browserId))
      focusPageWhenLive(bridge, tab.browserId);
  }, [bridge, pages, tab.browserId, visible, live]);

  // The pictures lie where the view lay: all the place, or its chosen width in the middle.
  const pictureAt = picture
    ? (() => {
        const view = viewIn(
          { left: 0, top: 0, width: picture.box.width, height: picture.box.height },
          narrow,
        );
        return { left: view.x, width: view.width, height: view.height };
      })()
    : undefined;

  // The page's keys pressed anywhere in the tab are the page's, never the app's: with no page
  // they do nothing. A listener of the tab's own, so the app's window listener never sees them.
  const hasPageNow = useRef(hasPage);
  hasPageNow.current = hasPage;
  const annotateNow = useRef(annotate);
  annotateNow.current = annotate;
  useEffect(() => {
    const element = root.current;
    if (!bridge || !element) return;
    const tabId = tab.browserId;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Tab') {
        if (
          !live ||
          !canInteract ||
          event.shiftKey ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        // The DOM handles Tab between the head and its action rows. Only the last button
        // before the native page needs to pass focus across the view boundary.
        const actions = element.querySelectorAll<HTMLButtonElement>(
          '[data-browser-find] button:enabled, [data-slot="preview-control"] button:enabled, [data-browser-line="permission"] button:enabled, [data-browser-line="download"] button:enabled',
        );
        if (event.target === (actions.item(actions.length - 1) ?? more.current)) {
          event.preventDefault();
          focusPageWhenLive(bridge, tabId);
        }
        return;
      }
      if (
        (isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.key.toLowerCase() === 'f'
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (hasDocument && canInteract) tabs?.pages.openFind(tabId);
        return;
      }
      if (!canInteract) return;
      // The annotation mode's shortcut is heard only here, in its tab (browser-annotate.md 켜고
      // 끄기); a page's press comes back from the desktop with its tab.
      if (shortcutFor(event)?.id === 'browser.annotate') {
        event.preventDefault();
        event.stopPropagation();
        annotateNow.current?.toggle(tabId, 'shortcut');
        return;
      }
      const key = pageKey(event);
      if (!key) return;
      event.preventDefault();
      event.stopPropagation();
      if (!hasPageNow.current) return;
      if (key === 'reload') void bridge.reload(tabId).catch(() => {});
      else void bridge.zoom(tabId, key).catch(() => {});
    };
    element.addEventListener('keydown', onKeyDown);
    return () => element.removeEventListener('keydown', onKeyDown);
  }, [bridge, tab.browserId, live, hasDocument, canInteract, tabs]);

  if (!tabs) return null;
  const tabId = tab.browserId;
  const act = (run: (id: string) => Promise<unknown>) => () => void run(tabId).catch(() => {});
  const { bridge: b } = tabs;
  const loginOrigin = originOf(page?.url ?? null);
  const maySave =
    b.saveProofAuth &&
    live &&
    !page?.loading &&
    !controlBusy &&
    canInteract &&
    loginOrigin &&
    ProofOrigin.safeParse(loginOrigin).success &&
    (preview
      ? control?.phase === 'human' && loginOrigin.startsWith('http://127.0.0.2:')
      : /^http:\/\/(localhost|127\.0\.0\.1):/.test(loginOrigin));
  const changeControl = () => {
    if (!control || controlBusy || !b.previewControl) return;
    const action = control.phase === 'human' ? 'release' : 'take';
    setControlError(false);
    setControlPending(action);
    void b
      .previewControl(tabId, action, control.epoch)
      .catch(() => setControlError(true))
      .finally(() => setControlPending(null));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (preview || draft === null) return;
    const typed = draft;
    void tabs.navigate(tabId, typed).then(
      (result) => {
        setUnsupported(!result.ok);
        if (result.ok) setDraft(null);
      },
      () => {},
    );
  };
  const attachScreenshot = async () => {
    const port = composer?.get();
    if (takingScreenshot.current || !port?.attachScreenshot) return;
    takingScreenshot.current = true;
    const request = ++captureRequest.current;
    setScreenshot('pending');
    try {
      const bytes = await b.screenshot(tabId);
      if (
        !tabs.visiting() ||
        !root.current?.hasAttribute(PAGE_ON_SCREEN) ||
        composer?.get() !== port
      ) {
        setScreenshot('idle');
        return;
      }
      const file = new File([new Uint8Array(bytes)], 'screenshot.png', { type: 'image/png' });
      if (await port.attachScreenshot(file)) {
        setScreenshot('done');
        window.setTimeout(() => {
          if (captureRequest.current === request) setScreenshot('idle');
        }, 1500);
      } else setScreenshot('idle');
    } catch {
      setScreenshot('failed');
    } finally {
      takingScreenshot.current = false;
    }
  };
  const closeFind = () => {
    tabs.pages.closeFind(tabId);
    void b
      .stopFind(tabId)
      .then(() => focusPageWhenLive(b, tabId))
      .catch(() => {});
  };
  const searchPage = (query: string, step: 'new' | 'next' | 'previous') => {
    if (step === 'new') tabs.pages.changeFind(tabId, { query, active: 0, matches: 0 });
    void (query ? b.find(tabId, query, step) : b.stopFind(tabId)).catch(() =>
      tabs.pages.closeFind(tabId),
    );
  };
  const openSystem = () => {
    if (page?.url) void desktop?.openExternal(page.url).catch(() => {});
  };
  const copy = () => {
    if (shown) void navigator.clipboard?.writeText(shown).catch(() => {});
  };
  // 돌아가기: the page before in the tab, or with none an ordinary tab empties to a new tab.
  const goBack = () => {
    if (page?.canGoBack) {
      void b.back(tabId).catch(() => {});
      return;
    }
    const failed = page?.url ?? '';
    void tabs.reset(tabId).then(
      () => {
        chooseAll.current = true;
        setUnsupported(false);
        setDraft(failed);
      },
      () => {},
    );
  };
  return (
    <div
      ref={root}
      className="flex min-h-0 flex-1 flex-col"
      data-slot="browser-tab"
      data-browser-tab={tabId}
      {...{
        [PAGE_ON_SCREEN]: visible && live ? '' : undefined,
        [PAGE_STILL]: still ? '' : undefined,
      }}
    >
      <div className="relative flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <Tooltip content={t('back')}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('back')}
            disabled={!canInteract || !hasPage || !page?.canGoBack}
            onClick={act((id) => b.back(id))}
          >
            <ArrowLeft />
          </Button>
        </Tooltip>
        <Tooltip content={t('forward')}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('forward')}
            disabled={!canInteract || !hasPage || !page?.canGoForward}
            onClick={act((id) => b.forward(id))}
          >
            <ArrowRight />
          </Button>
        </Tooltip>
        {page?.loading ? (
          <Tooltip content={t('stop')}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('stop')}
              disabled={!canInteract}
              onClick={act((id) => b.stop(id))}
            >
              <X />
            </Button>
          </Tooltip>
        ) : (
          <Tooltip content={t('reload')}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('reload')}
              disabled={!hasPage || !canInteract}
              onClick={act((id) => b.reload(id))}
            >
              <RefreshCw />
            </Button>
          </Tooltip>
        )}
        <form className="min-w-0 flex-1" onSubmit={submit}>
          <Input
            ref={address}
            data-browser-address=""
            aria-label={t('address')}
            aria-invalid={unsupported || undefined}
            readOnly={preview}
            value={draft ?? rejectedLink ?? shown}
            onChange={(event) => {
              if (rejectedLink) tabs.pages.rejectLink(tabId, null);
              setDraft(event.currentTarget.value);
              setUnsupported(false);
            }}
            onBlur={() => {
              if (!unsupported) setDraft(null);
            }}
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        <Tooltip content={t('attachScreenshot')}>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('attachScreenshot')}
            disabled={
              !visible ||
              !hasDocument ||
              page?.loading ||
              !canInteract ||
              !screenshotPort?.attachScreenshot ||
              screenshot === 'pending'
            }
            onClick={attachScreenshot}
          >
            {screenshot === 'done' ? <Check /> : <Camera />}
          </Button>
        </Tooltip>
        {annotate ? (
          <Tooltip content={t('annotate')} shortcut={shortcutLabel('browser.annotate')}>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('annotate')}
              aria-pressed={annotating}
              data-pressed={annotating ? '' : undefined}
              disabled={!canInteract || (!live && !annotating)}
              onClick={() => annotate.toggle(tabId, 'button')}
            >
              <SquarePen />
            </Button>
          </Tooltip>
        ) : null}
        <Menu>
          <Tooltip content={t('more')}>
            <MenuTrigger
              render={<Button ref={more} size="icon" variant="ghost" aria-label={t('more')} />}
            >
              <Ellipsis />
            </MenuTrigger>
          </Tooltip>
          <MenuPopup align="end">
            <MenuItem
              disabled={preview || !page?.url}
              description={preview ? t('previewInside') : undefined}
              onClick={openSystem}
            >
              {t('openSystem')}
            </MenuItem>
            <MenuItem disabled={!shown} onClick={copy}>
              {t('copyAddress')}
            </MenuItem>
            {hasDocument && canInteract ? (
              <MenuItem onClick={() => tabs.pages.openFind(tabId)}>{t('findInPage')}</MenuItem>
            ) : null}
            {maySave ? (
              <MenuItem onClick={() => setLoginFor({ origin: loginOrigin, epoch: control?.epoch })}>
                {t('saveProofLogin')}
              </MenuItem>
            ) : null}
            {preview ? (
              <MenuSub>
                <MenuSubTrigger>{t('viewWidth')}</MenuSubTrigger>
                <MenuSubPopup>
                  <MenuRadioGroup
                    value={viewWidth}
                    onValueChange={(value) => setViewWidth(value as ViewWidth)}
                  >
                    <MenuRadioItem value="full" closeOnClick>
                      {t('widthFull')}
                    </MenuRadioItem>
                    <MenuRadioItem value="tablet" closeOnClick>
                      {t('widthTablet')}
                    </MenuRadioItem>
                    <MenuRadioItem value="mobile" closeOnClick>
                      {t('widthMobile')}
                    </MenuRadioItem>
                  </MenuRadioGroup>
                </MenuSubPopup>
              </MenuSub>
            ) : (
              <>
                <MenuItem
                  disabled={!page?.url}
                  onClick={() => {
                    const origin = originOf(page?.url ?? null);
                    if (origin) setPermissionsOf(origin);
                  }}
                >
                  {t('sitePermissions')}
                </MenuItem>
                <MenuItem onClick={() => setClearing(true)}>{t('clearData')}</MenuItem>
              </>
            )}
          </MenuPopup>
        </Menu>
        {page?.loading ? (
          <div
            aria-hidden="true"
            data-slot="browser-progress"
            className="pulse-soft absolute inset-x-0 bottom-0 h-0.5 bg-foreground"
          />
        ) : null}
      </div>
      {find && live && canInteract ? (
        <search
          data-browser-find=""
          className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (
              event.key === 'Escape' ||
              (event.key === 'Enter' && event.target === findInput.current)
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') closeFind();
              else if (find.query) searchPage(find.query, event.shiftKey ? 'previous' : 'next');
            }
          }}
        >
          <Input
            ref={findInput}
            className="min-w-0 flex-1"
            aria-label={t('findInPage')}
            placeholder={t('findInPage')}
            value={find.query}
            onChange={(e) => searchPage(e.currentTarget.value, 'new')}
          />
          {find.query ? (
            <span role="status" className="text-caption tabular-nums">
              {find.active}/{find.matches}
            </span>
          ) : null}
          <Tooltip content={t('previousMatch')}>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={t('previousMatch')}
              disabled={!find.matches}
              onClick={() => searchPage(find.query, 'previous')}
            >
              <ArrowUp />
            </Button>
          </Tooltip>
          <Tooltip content={t('nextMatch')}>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={t('nextMatch')}
              disabled={!find.matches}
              onClick={() => searchPage(find.query, 'next')}
            >
              <ArrowDown />
            </Button>
          </Tooltip>
          <Tooltip content={t('closeFind')}>
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label={t('closeFind')}
              onClick={closeFind}
            >
              <X />
            </Button>
          </Tooltip>
        </search>
      ) : null}
      {control && control.phase !== 'closed' ? (
        <div
          data-slot="preview-control"
          className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1"
        >
          <p role="status" className="min-w-0">
            <Badge
              variant="dot"
              size="compact"
              color={controlBusy ? 'amber' : control.phase === 'human' ? 'green' : 'blue'}
              className="max-w-full"
            >
              <span className="truncate">
                {t(
                  control.phase === 'releasing' || controlPending === 'release'
                    ? 'returningControl'
                    : control.phase === 'taking' || controlPending === 'take'
                      ? 'takingControl'
                      : control.phase === 'human'
                        ? 'youControl'
                        : 'agentControls',
                )}
              </span>
            </Badge>
          </p>
          {b.previewControl ? (
            <Button
              size="compact"
              variant="secondary"
              className="ml-auto shrink-0"
              aria-disabled={controlBusy || undefined}
              onClick={changeControl}
            >
              {t(
                control.phase === 'human' || control.phase === 'releasing'
                  ? 'returnControl'
                  : 'takeControl',
              )}
            </Button>
          ) : null}
        </div>
      ) : null}
      {controlError && control?.phase !== 'closed' ? (
        <p role="status" className="px-3 py-1 text-caption text-destructive">
          {t('controlError')}
        </p>
      ) : null}
      {unsupported || screenshot === 'failed' ? (
        <p role="alert" className="px-3 py-1 text-caption text-destructive">
          {t(unsupported ? 'onlyWeb' : 'screenshotFailed')}
        </p>
      ) : null}
      {/* Polite news of the page: loading, failing, closing itself, ending. */}
      <PermissionLines bridge={b} tabId={tabId} />
      <DownloadLines bridge={b} tabId={tabId} />
      <LoginDialog bridge={b} tabId={tabId} visible={visible} />
      <p role="status" className="sr-only">
        {announce(page, t)}
      </p>
      <div
        ref={area}
        data-slot="browser-page"
        data-live={live ? '' : undefined}
        className="relative min-h-0 flex-1 overflow-hidden"
      >
        {picture ? (
          // The page as it was, while the app lies over it: it takes no press or wheel, and it
          // is never kept once the live view is back.
          <img
            data-slot="browser-still"
            src={picture.dataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            onPointerDown={(event) => event.preventDefault()}
            onWheel={(event) => event.preventDefault()}
            style={pictureAt}
            className="absolute top-0 left-0 max-w-none select-none"
          />
        ) : null}
        {picture?.overlay ? (
          // The annotation overlay as it was, over the page's picture, the same size and place.
          <img
            data-slot="browser-still-overlay"
            src={picture.overlay.dataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            onPointerDown={(event) => event.preventDefault()}
            onWheel={(event) => event.preventDefault()}
            style={pictureAt}
            className="absolute top-0 left-0 max-w-none select-none"
          />
        ) : null}
        <PagePlace
          page={page}
          onRetry={canInteract ? act((id) => b.reload(id)) : null}
          onReopen={act((id) => b.reopen(id))}
          onBack={preview && !page?.canGoBack ? null : goBack}
          onProceed={(challengeId) =>
            void tabs.bridge.proceedCertificate(tabId, challengeId).catch(() => {})
          }
          onSystem={preview ? null : openSystem}
        />
      </div>
      <BlockedLine bridge={b} tabId={tabId} blocked={preview ? (page?.blocked ?? null) : null} />
      {maySave &&
      loginFor &&
      loginFor.origin === loginOrigin &&
      loginFor.epoch === control?.epoch &&
      b.saveProofAuth ? (
        <TestSignInDialog
          save={b.saveProofAuth}
          origin={loginFor.origin}
          epoch={loginFor.epoch}
          tabId={tabId}
          projectId={tabs.projectId}
          sessionId={tabs.sessionId}
          onClose={() => setLoginFor(null)}
        />
      ) : null}
      <SitePermissionsDialog
        bridge={b}
        projectId={tabs.projectId}
        origin={permissionsOf}
        onClose={() => setPermissionsOf(null)}
      />
      <ClearDataDialog
        bridge={b}
        projectId={tabs.projectId}
        open={clearing}
        onClose={() => setClearing(false)}
      />
    </div>
  );
}

function originOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function announce(page: BrowserTabState | undefined, t: Translate): string {
  if (!page) return '';
  if (page.loading) return t('loading');
  if (page.page === 'failed') return failureText(page.failure, t);
  if (page.page === 'closed-itself') return t('closedItself');
  if (page.page === 'ended') return t('ended');
  return '';
}

function failureText(failure: BrowserFailure | null, t: Translate): string {
  if (failure?.certificate) return t('certificate.title');
  switch (failure?.kind) {
    case 'name-not-resolved':
      return t('failure.nameNotResolved');
    case 'connection-refused':
      return t('failure.connectionRefused');
    case 'timed-out':
      return t('failure.timedOut');
    case 'offline':
      return t('failure.offline');
    case 'crashed':
      return t('failure.crashed');
    default:
      return t('failure.other');
  }
}

function certificateReason(
  reason: NonNullable<BrowserFailure['certificate']>['reason'],
  t: Translate,
): string {
  switch (reason) {
    case 'expired':
      return t('certificate.expired');
    case 'name-mismatch':
      return t('certificate.nameMismatch');
    case 'self-signed':
      return t('certificate.selfSigned');
    case 'untrusted':
      return t('certificate.untrusted');
    case 'revoked':
      return t('certificate.revoked');
    default:
      return t('certificate.other');
  }
}

/**
 * What the page's place shows when no live page is over it: a line (two for a certificate) and
 * its buttons, placed as the panel's own empty body is, never a box. An empty new tab shows
 * nothing.
 */
function PagePlace({
  page,
  onRetry,
  onReopen,
  onBack,
  onProceed,
  onSystem,
}: {
  page: BrowserTabState | undefined;
  onRetry: (() => void) | null;
  onReopen: () => void;
  /** Null where there is no way back (a preview tab with no page before). */
  onBack: (() => void) | null;
  onProceed: (challengeId: string) => void;
  onSystem: (() => void) | null;
}) {
  const t = useBrowserT();
  const reopen = useRef<HTMLButtonElement>(null);
  // The page closed itself while it had the focus: the focus goes to "다시 열기".
  const closedWithFocus = page?.page === 'closed-itself' && page.pageFocused;
  useEffect(() => {
    if (closedWithFocus) reopen.current?.focus();
  }, [closedWithFocus]);
  if (!page || page.page === 'none' || page.page === 'live') return null;
  const system = onSystem ? (
    <Button variant="tertiary" onClick={onSystem}>
      {t('openSystem')}
    </Button>
  ) : null;
  let line: string;
  let reason: string | null = null;
  let actions: ReactNode = null;
  if (page.page === 'failed' && page.failure?.certificate) {
    const { reason: why, challengeId } = page.failure.certificate;
    line = t('certificate.title');
    reason = certificateReason(why, t);
    actions = (
      <>
        {onBack ? (
          <Button variant="tertiary" onClick={onBack}>
            {t('goBack')}
          </Button>
        ) : null}
        {system}
        {challengeId ? (
          <Button variant="tertiary" onClick={() => onProceed(challengeId)}>
            {t('openAnyway')}
          </Button>
        ) : null}
      </>
    );
  } else if (page.page === 'failed') {
    line = failureText(page.failure, t);
    actions = (
      <>
        {onRetry ? (
          <Button variant="tertiary" onClick={onRetry}>
            {t('tryAgain')}
          </Button>
        ) : null}
        {system}
      </>
    );
  } else if (page.page === 'closed-itself') {
    line = t('closedItself');
    actions = (
      <Button ref={reopen} variant="tertiary" onClick={onReopen}>
        {t('reopen')}
      </Button>
    );
  } else line = t('ended');
  return (
    <div className="grid h-full min-h-0 justify-center overflow-auto [grid-template-columns:min(320px,calc(100%-32px))] [grid-template-rows:max(48px,28%)_auto_1fr]">
      <div className="row-start-2 flex flex-col items-start gap-2">
        <p className="text-body text-foreground">{line}</p>
        {reason ? <p className="text-caption text-muted-foreground">{reason}</p> : null}
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
