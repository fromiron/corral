import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { app, BrowserWindow } from 'electron';
import { startCanvasViewer } from './canvas-viewer.js';

async function check() {
  try {
    const window = await startCanvasViewer();
    const wc = window.webContents;
    const frame = wc.mainFrame.frames[0];
    const original = frame.url;
    const read = (js) => frame.executeJavaScript(js, true);
    assert.equal(await read('document.querySelector("output").textContent'), 'loaded');
    assert.equal(await read('typeof window.corralDesktop'), 'undefined');
    assert.equal(await read('typeof require'), 'undefined');
    assert.equal(await read('window.origin'), 'null');
    assert.equal(wc.session.isPersistent(), false);
    assert.equal(wc.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp');
    assert.ok(
      Object.values(networkInterfaces())
        .flat()
        .every((iface) => iface.internal),
    );
    assert.ok(app.commandLine.hasSwitch('dns-prefetch-disable'));
    assert.equal(await wc.session.cookies.get({}).then((cookies) => cookies.length), 0);
    const requests = [];
    wc.session.webRequest.onCompleted((details) => requests.push(details.url));
    let downloads = 0;
    wc.session.on('will-download', () => downloads++);
    await read(
      'parent.postMessage("canvas-test", "*"); window.open("http://127.0.0.2:9000/"); undefined',
    );
    await read('document.querySelector("a[download]").click(); undefined');
    const mode = await read('document.querySelector("output").dataset.mode');
    if (mode === 'self') {
      assert.equal(await read('document.images[0].naturalWidth'), 0);
      const candidates = await read(`(async()=>{
        if(typeof RTCPeerConnection==='undefined')return [];
        const peer=new RTCPeerConnection({iceServers:[]});
        try{
          peer.createDataChannel('local-check');
          const addresses=[];
          const gathered=new Promise(resolve=>{peer.onicecandidate=event=>{
            if(event.candidate)addresses.push(event.candidate.address);
            else resolve(addresses);
          }});
          await peer.setLocalDescription(await peer.createOffer());
          return await gathered;
        }finally{peer.close();}
      })()`);
      assert.deepEqual(candidates, []);
    }
    const actions = {
      form: 'document.querySelector("button").click()',
      link: 'document.querySelector("#link").click()',
      self: 'location.assign("http://127.0.0.2:9000/")',
      refresh:
        'const meta=document.createElement("meta");meta.httpEquiv="refresh";meta.content="0;url=http://127.0.0.2:9000/";document.head.append(meta)',
    };
    assert.ok(Object.hasOwn(actions, mode));
    await read(`setTimeout(()=>{${actions[mode]}},0); undefined`);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(wc.mainFrame.frames[0]?.url, original);
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.equal(downloads, 0);
    assert.deepEqual(requests, []);
    assert.equal(await wc.executeJavaScript('typeof window.corralDesktop'), 'undefined');
    app.exit(0);
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
    app.exit(1);
  }
}
void check();
