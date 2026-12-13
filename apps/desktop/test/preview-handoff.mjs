import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { app, BrowserWindow, session, View, WebContentsView } from 'electron';
import { BrowserTabs } from '../src/browser-tabs.ts';
import { forwardPreviewBrowser } from '../src/preview-browser-ipc.ts';

app.setPath('userData', process.argv[2]);
void app
  .whenReady()
  .then(() => {
    const window = new BrowserWindow({ show: false });
    const pages = [];
    const shields = [];
    const input = createInterface({ input: process.stdin });
    const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
    let target;
    let saved = 0;
    const tabs = new BrowserTabs({
      saveProofAuth: async ({ selection, source, storageState }) => {
        const { origin } = selection;
        assert.equal(source.kind, origin.startsWith('http://127.0.0.2:') ? 'managed' : 'page');
        if (source.kind === 'managed') assert.equal(source.expectedEpoch, 1);
        assert.equal(storageState.cookies.length, 1);
        const cookie = storageState.cookies[0];
        assert.equal(cookie.name, 'app_test');
        assert.equal(cookie.domain, new URL(origin).hostname);
        assert.equal(cookie.path, '/account');
        assert.equal(cookie.secure, false);
        assert.equal(cookie.httpOnly, true);
        assert.equal(cookie.sameSite, 'Strict');
        assert.ok(cookie.expires > Date.now() / 1000);
        const stores = storageState.origins;
        assert.equal(stores.length, 1);
        assert.equal(stores[0].origin, origin);
        assert.deepEqual(
          stores[0].localStorage.map((item) => item.name),
          ['selected'],
        );
        assert.deepEqual(
          stores[0].indexedDB.map((item) => item.name),
          ['testSelected'],
        );
        const data = stores[0].indexedDB[0].stores[0];
        assert.equal(data.name, 'account');
        assert.equal(data.keyPath, 'key');
        assert.deepEqual(data.records, [{ value: { key: 'login', code: 42 } }]);
        assert.deepEqual(data.indexes, [
          { name: 'code', keyPath: 'code', unique: true, multiEntry: false },
        ]);
        saved++;
      },
      surface: () => window.contentView,
      session: (partition) => session.fromPartition(partition),
      createView: ({ session, webPreferences }) => {
        const view = new WebContentsView({ webPreferences: { ...webPreferences, session } });
        pages.push(view.webContents);
        return view;
      },
      createInputShield: () => {
        const shield = new View();
        shields.push(shield);
        return shield;
      },
      resolveLease: async () => target,
      previewControl: (...fields) => {
        const id = crypto.randomUUID();
        return new Promise((resolve, reject) => {
          const receive = (line) => {
            const message = JSON.parse(line);
            if (message.type !== 'test-viewer-result' || message.id !== id) return;
            input.off('line', receive);
            if (message.error) reject(new Error(message.error));
            else resolve(message.result);
          };
          input.on('line', receive);
          send({ type: 'test-viewer', id, fields });
        });
      },
      send: () => {},
      focusHost: () => window.webContents.focus(),
      hostZoom: () => 1,
      files: { read: () => null, write: () => {}, remove: () => {} },
      hostKey: () => 'test-host',
      now: Date.now,
      id: () => crypto.randomUUID(),
      every: (ms, callback) => {
        const timer = setInterval(callback, ms);
        return () => clearInterval(timer);
      },
    });
    const tabId = 'viewer_tab';
    input.on('line', (line) => {
      const message = JSON.parse(line);
      if (message.type === 'preview-browser-open') target = message.target;
      if (forwardPreviewBrowser(tabs, message, send)) return;
      if (message.type === 'test-viewer-result') return;
      void (async () => {
        switch (message.type) {
          case 'test-open':
            target = message.target;
            assert.equal(target.shared, true);
            await tabs.openPreview(tabId, message.sessionId, message.leaseId);
            tabs.place(tabId, { x: 0, y: 0, width: 640, height: 480 });
            window.showInactive();
            assert.equal(
              pages.filter((contents) => contents.session === pages[0].session).length,
              1,
            );
            return;
          case 'test-status':
            return tabs.controlStatus(tabId);
          case 'test-shield':
            return shields[0].getVisible();
          case 'test-loading':
            return pages[0].isLoading();
          case 'test-control':
            return tabs.changeControl(tabId, message.action, message.epoch);
          case 'test-detach': {
            tabs.unload(tabId);
            const preview = window.contentView.children.find(
              (view) => view.webContents === pages[0],
            );
            const bounds = preview?.getBounds();
            assert.ok(bounds && bounds.x + bounds.width <= 0 && bounds.y + bounds.height <= 0);
            return;
          }
          case 'test-context':
            return pages[0].executeJavaScript(
              '({ title: document.title, bridge: typeof window.corralDesktop, require: typeof require, cookie: document.cookie })',
            );
          case 'test-unblock':
            return pages[0].executeJavaScript(
              "document.querySelector('output').textContent = 'Drain marker'",
            );
          case 'test-button':
            return pages[0].executeJavaScript("document.querySelector('button').textContent");
          case 'test-edit':
            await pages[0].executeJavaScript(
              "document.querySelector('input').focus(); document.querySelector('input').select()",
            );
            pages[0].focus();
            await pages[0].insertText(message.text);
            return pages[0].executeJavaScript("document.querySelector('input').value");
          case 'test-diagnostic':
            return pages[0].executeJavaScript(`new Promise(resolve => {
              console.error(${JSON.stringify(message.diagnostic)});
              setTimeout(() => { throw new Error(${JSON.stringify(message.exception)}); }, 0);
              setTimeout(resolve, 0);
            })`);
          case 'test-save-login': {
            const managed = message.source === 'managed';
            const active = managed ? pages[0] : pages.at(-1);
            if (active.isLoading())
              await new Promise((resolve) => active.once('did-stop-loading', resolve));
            const origin = new URL(active.getURL()).origin;
            await active.session.cookies.set({
              url: origin + '/account',
              name: 'app_test',
              path: '/account',
              value: 'synthetic',
              expirationDate: Math.floor(Date.now() / 1000) + 1800,
              httpOnly: true,
              sameSite: 'strict',
            });
            await active.executeJavaScript(`(async()=>{
              localStorage.setItem('selected','example');
              localStorage.setItem('unselected','ignore');
              await Promise.all(['testSelected','testOther'].map(name=>new Promise((ok,bad)=>{
                const open=indexedDB.open(name,1);
                open.onupgradeneeded=()=>{const store=open.result.createObjectStore('account',{keyPath:'key'});store.createIndex('code','code',{unique:true});store.put({key:'login',code:42})};
                open.onerror=bad;
                open.onsuccess=()=>{open.result.close();ok()};
              })));
            })()`);
            const tab = managed ? tabId : 'ordinary';
            if (!managed) tabs.place(tab, { x: 0, y: 0, width: 480, height: 360 });
            const selection = {
              sessionId: 'session_main',
              projectId: 'project_fixture',
              bindingId: 'binding',
              copyGeneration: 1,
              scenarioId: 'account',
              scenarioRevision: 1,
              origin,
              signedInText: 'Sign out',
              cookies: ['app_test'],
              localStorage: ['selected'],
              indexedDB: ['testSelected'],
            };
            const before = saved;
            const epoch = managed ? 1 : undefined;
            for (const wrong of [
              { origin: 'http://localhost:15555' },
              managed ? { sessionId: 'another' } : { projectId: 'another' },
            ])
              await assert.rejects(tabs.saveProofAuth(tab, { ...selection, ...wrong }, epoch));
            if (managed) await assert.rejects(tabs.saveProofAuth(tab, selection, 0));
            assert.equal(saved, before);
            const reply = await tabs.saveProofAuth(tab, selection, epoch);
            assert.equal(reply, undefined);
            assert.equal(saved, before + 1);
            return { saved };
          }
          case 'test-general': {
            tabs.navigate('ordinary', 'project_fixture', message.url);
            assert.equal(tabs.controlStatus('ordinary'), null);
            await assert.rejects(tabs.changeControl('ordinary', 'take', 0));
            const other = pages.at(-1);
            assert.notEqual(other.session, pages[0].session);
            await other.session.cookies.set({
              url: message.url,
              name: 'account',
              value: 'project',
            });
            assert.equal(await pages[0].executeJavaScript('document.cookie'), 'owned=yes');
            return;
          }
        }
      })().then(
        (result) => send({ id: message.id, result }),
        (error) => send({ id: message.id, error: error.message }),
      );
    });
    input.once('close', () => {
      tabs.closeAll();
      app.exit(0);
    });
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
