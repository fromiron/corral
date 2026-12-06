import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from '@typescript/typescript6';
import { expect, it } from 'vitest';
import { registerCanvas } from '../../server/src/interactive-canvas/service.ts';
import { canvasProcess } from '../src/canvas-process.ts';
import { canvasRequestAllowed, trustedSender } from '../src/security.ts';

const studio = 'http://127.0.0.1:4100';
const doc = 'http://127.0.0.3:4101/document/abc';
const shell = `${studio}/interactive-canvas-shell`;
it('admits only the initial shell and exact iframe, denying navigation, meta refresh, links, form targets and external resources', () => {
  expect(canvasRequestAllowed(shell, doc, shell, 'mainFrame', 'GET')).toBe(true);
  expect(canvasRequestAllowed(shell, doc, doc, 'subFrame', 'GET')).toBe(true);
  for (const url of [
    studio,
    'http://127.0.0.2:4100/',
    `${doc}?other`,
    'about:blank',
    'file:///tmp/example',
  ]) {
    for (const type of ['mainFrame', 'subFrame', 'stylesheet', 'image', 'webSocket', 'other'])
      expect(canvasRequestAllowed(shell, doc, url, type, 'GET')).toBe(false);
  }
  expect(canvasRequestAllowed(shell, doc, doc, 'subFrame', 'POST')).toBe(false);
  expect(trustedSender(doc, studio, 'corral://startup/', false)).toBe(false);
});

const binary = process.env.CORRAL_CANVAS_TEST_ELECTRON;
it.runIf(binary)(
  'renders under Chromium containment and ends a stalled renderer from the host',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'corral-canvas-test-'));
    const studio = 'http://127.0.0.1:4213';
    const canvas = await registerCanvas(studio, {
      html: `<output></output><script>document.querySelector('output').textContent='loaded'</script>
    <link rel="stylesheet" href="http://127.0.0.2:9000/example.css"><img src="http://127.0.0.2:9000/image.png">
    <link rel="dns-prefetch" href="//example.invalid">
    <form><button formaction="http://127.0.0.2:9000/">Submit</button></form>
    <a id="link" href="http://127.0.0.2:9000/">Link</a><a download href="data:text/plain,hello">Download</a>`,
    });
    try {
      for (const name of ['canvas-viewer', 'security']) {
        if (process.env.CORRAL_CANVAS_TEST_DIST) {
          await copyFile(
            join(process.env.CORRAL_CANVAS_TEST_DIST, name + '.js'),
            join(folder, name + '.js'),
          );
          continue;
        }
        const path = new URL(`../src/${name}.ts`, import.meta.url);
        const code = ts.transpileModule(await readFile(path, 'utf8'), {
          compilerOptions: {
            target: ts.ScriptTarget.ES2023,
            module: ts.ModuleKind.ESNext,
            rewriteRelativeImportExtensions: true,
          },
        }).outputText;
        await writeFile(join(folder, `${name}.js`), code);
      }
      await copyFile(new URL('./canvas-check.mjs', import.meta.url), join(folder, 'test.mjs'));
      const response = await fetch(canvas.url, { headers: { 'sec-fetch-dest': 'iframe' } });
      const document = {
        studio,
        url: canvas.url,
        html: await response.text(),
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': response.headers.get('content-security-policy')!,
          'x-dns-prefetch-control': 'off',
        },
      };
      for (const mode of ['form', 'link', 'self', 'refresh']) {
        const fixture = {
          ...document,
          html: document.html.replace('<output>', `<output data-mode="${mode}">`),
        };
        const app = canvasProcess(fixture, binary!, join(folder, 'test.mjs'), 10_000);
        await app.ready;
        await app.closed;
      }
      const stalled = canvasProcess(
        { ...document, html: '<script>while(performance.now()<30000){}</script>' },
        binary!,
        join(folder, 'test.mjs'),
        1500,
      );
      await expect(stalled.ready).rejects.toThrow();
      await expect(stalled.closed).rejects.toThrow();
    } finally {
      await canvas.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
  30_000,
);
