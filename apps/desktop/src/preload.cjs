const { contextBridge, ipcRenderer, webUtils } = require('electron');

// No generic IPC, shell, filesystem, or event objects cross into the page. Menu commands
// arrive as plain names only.
const COMMANDS = new Set([
  'palette',
  'help',
  'session.new',
  'session.previous',
  'session.next',
  'view.sidebar',
  'view.panel',
  'view.brief',
  'panel:changes',
  'panel:checks',
  'panel:trace',
  'settings',
  'composer.focus',
  'nav.back',
  'nav.forward',
]);
contextBridge.exposeInMainWorld(
  'corralDesktop',
  Object.freeze({
    info: () => ipcRenderer.invoke('desktop:info'),
    window: (action) => ipcRenderer.invoke('desktop:window', action),
    pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
    droppedFolderPath: (file) => webUtils.getPathForFile(file) || null,
    openWorkspace: () => ipcRenderer.invoke('desktop:open-workspace'),
    reopenWorkspace: () => ipcRenderer.invoke('desktop:reopen-workspace'),
    notices: () => ipcRenderer.invoke('desktop:notices'),
    diagnostics: Object.freeze({
      preview: () => ipcRenderer.invoke('desktop:diagnostics-preview'),
      export: (preview) => ipcRenderer.invoke('desktop:diagnostics-export', preview),
    }),
    setCliPath: (action) => ipcRenderer.invoke('desktop:cli-path', action),
    shortcuts: (bindings, views) => ipcRenderer.invoke('desktop:shortcuts', bindings, views),
    openInteractiveCanvas: (id) => ipcRenderer.invoke('desktop:open-interactive-canvas', id),
    openPreview: (sessionId, leaseId) =>
      ipcRenderer.invoke('desktop:open-preview', sessionId, leaseId),
    capturePreview: (sessionId, leaseId, options) =>
      ipcRenderer.invoke('desktop:capture-preview', sessionId, leaseId, options),
    cancelPreviewCapture: (sessionId, leaseId) =>
      ipcRenderer.invoke('desktop:cancel-preview-capture', sessionId, leaseId),
    revealWorkspace: () => ipcRenderer.invoke('desktop:reveal-workspace'),
    editors: Object.freeze({
      listEditors: () => ipcRenderer.invoke('desktop:list-editors'),
      preferEditor: (editorId) => ipcRenderer.invoke('desktop:prefer-editor', editorId),
      openWorktree: (sessionId, editorId, expectedGeneration, expectedBindingId) =>
        ipcRenderer.invoke(
          'desktop:open-worktree',
          sessionId,
          editorId,
          expectedGeneration,
          expectedBindingId,
        ),
      revealWorktree: (sessionId, expectedGeneration, expectedBindingId) =>
        ipcRenderer.invoke(
          'desktop:reveal-worktree',
          sessionId,
          expectedGeneration,
          expectedBindingId,
        ),
    }),
    openExternal: (url) => ipcRenderer.invoke('desktop:external', url),
    retry: () => ipcRenderer.invoke('desktop:retry'),
    theme: (dark) => ipcRenderer.invoke('desktop:theme', dark === true),
    locale: (value) => ipcRenderer.invoke('desktop:locale', String(value)),
    notify: (title, body, target) =>
      ipcRenderer.invoke('desktop:notify', { title: String(title), body: String(body), target }),
    onNotification: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, target) => callback(target);
      ipcRenderer.on('desktop:notification', listener);
      return () => ipcRenderer.removeListener('desktop:notification', listener);
    },
    badge: (count) => ipcRenderer.invoke('desktop:badge', Number(count)),
    onQuitShortcut: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, hint) => {
        if (hint?.state === 'down' || hint?.state === 'up') callback({ state: hint.state });
      };
      ipcRenderer.on('desktop:quit-shortcut', listener);
      return () => ipcRenderer.removeListener('desktop:quit-shortcut', listener);
    },
    onCommand: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, id) => {
        if (typeof id === 'string' && COMMANDS.has(id)) callback(id);
      };
      ipcRenderer.on('desktop:command', listener);
      return () => ipcRenderer.removeListener('desktop:command', listener);
    },
    // The session panel's browser tab (src/browser-bridge.ts has the shapes). Pages in it get
    // nothing of this: they have no preload.
    browser: Object.freeze({
      navigate: (tabId, projectId, address) =>
        ipcRenderer.invoke('desktop:browser-navigate', tabId, projectId, address),
      openPreview: (tabId, sessionId, leaseId) =>
        ipcRenderer.invoke('desktop:browser-open-preview', tabId, sessionId, leaseId),
      saveProofAuth: (tabId, selection, epoch) =>
        ipcRenderer.invoke('desktop:browser-save-proof-auth', tabId, selection, epoch),
      previewControl: (tabId, action, epoch) =>
        ipcRenderer.invoke('desktop:browser-preview-control', tabId, action, epoch),
      previewControlStatus: (tabId) =>
        ipcRenderer.invoke('desktop:browser-preview-control-status', tabId),
      place: (tabId, rect) => ipcRenderer.invoke('desktop:browser-place', tabId, rect),
      close: (tabId) => ipcRenderer.invoke('desktop:browser-close', tabId),
      unload: (tabId) => ipcRenderer.invoke('desktop:browser-unload', tabId),
      reload: (tabId) => ipcRenderer.invoke('desktop:browser-reload', tabId),
      stop: (tabId) => ipcRenderer.invoke('desktop:browser-stop', tabId),
      back: (tabId) => ipcRenderer.invoke('desktop:browser-back', tabId),
      forward: (tabId) => ipcRenderer.invoke('desktop:browser-forward', tabId),
      reopen: (tabId) => ipcRenderer.invoke('desktop:browser-reopen', tabId),
      reset: (tabId) => ipcRenderer.invoke('desktop:browser-reset', tabId),
      find: (tabId, query, step) => ipcRenderer.invoke('desktop:browser-find', tabId, query, step),
      stopFind: (tabId) => ipcRenderer.invoke('desktop:browser-stop-find', tabId),
      screenshot: (tabId) => ipcRenderer.invoke('desktop:browser-screenshot', tabId),
      zoom: (tabId, zoom) => ipcRenderer.invoke('desktop:browser-zoom', tabId, zoom),
      focus: (tabId) => ipcRenderer.invoke('desktop:browser-focus', tabId),
      still: (tabId) => ipcRenderer.invoke('desktop:browser-still', tabId),
      freeze: (tabId, stillId) => ipcRenderer.invoke('desktop:browser-freeze', tabId, stillId),
      thaw: (tabId) => ipcRenderer.invoke('desktop:browser-thaw', tabId),
      answerPermission: (tabId, requestId, allow) =>
        ipcRenderer.invoke('desktop:browser-answer-permission', tabId, requestId, allow),
      sitePermissions: (projectId, origin) =>
        ipcRenderer.invoke('desktop:browser-site-permissions', projectId, origin),
      forgetPermission: (projectId, origin, permission) =>
        ipcRenderer.invoke('desktop:browser-forget-permission', projectId, origin, permission),
      answerLogin: (tabId, requestId, credentials) =>
        ipcRenderer.invoke('desktop:browser-answer-login', tabId, requestId, credentials),
      proceedCertificate: (tabId, challengeId) =>
        ipcRenderer.invoke('desktop:browser-proceed-certificate', tabId, challengeId),
      downloads: (tabId) => ipcRenderer.invoke('desktop:browser-downloads', tabId),
      cancelDownload: (downloadId) =>
        ipcRenderer.invoke('desktop:browser-cancel-download', downloadId),
      showDownload: (downloadId) => ipcRenderer.invoke('desktop:browser-show-download', downloadId),
      openBlocked: (tabId) => ipcRenderer.invoke('desktop:browser-open-blocked', tabId),
      clearProjectData: (projectId) =>
        ipcRenderer.invoke('desktop:browser-clear-project-data', projectId),
      removeProject: (projectId) => ipcRenderer.invoke('desktop:browser-remove-project', projectId),
      setShortcuts: (chords) => ipcRenderer.invoke('desktop:browser-set-shortcuts', chords),
      capturePreview: (tabId, options) =>
        ipcRenderer.invoke('desktop:browser-capture-preview', tabId, options),
      cancelPreviewCapture: (tabId) =>
        ipcRenderer.invoke('desktop:browser-cancel-preview-capture', tabId),
      // The annotation mode (src/annotate-bridge.ts); the overlay itself has its own preload.
      annotate: (tabId, on) => ipcRenderer.invoke('desktop:browser-annotate', tabId, on),
      annotateContext: (tabId, context) =>
        ipcRenderer.invoke('desktop:browser-annotate-context', tabId, context),
      answerAnnotate: (tabId, submitId, outcome) =>
        ipcRenderer.invoke('desktop:browser-answer-annotate', tabId, submitId, outcome),
      onEvent: (callback) => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, value) => {
          if (value && typeof value === 'object' && typeof value.type === 'string') callback(value);
        };
        ipcRenderer.on('desktop:browser-event', listener);
        return () => ipcRenderer.removeListener('desktop:browser-event', listener);
      },
    }),
  }),
);
