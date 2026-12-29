import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const repo = join(import.meta.dirname, '../../../..');
export const { packageManager } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
  packageManager: string;
};
const manager = readFileSync(join(repo, 'pnpm-lock.yaml'), 'utf8').split('\n---\n')[0];

export const workspaceFiles = {
  '.gitignore': 'node_modules/\n',
  'package.json': JSON.stringify({
    private: true,
    packageManager,
    dependencies: { 'fixture-local': 'workspace:*' },
    scripts: { postinstall: 'exit 1' },
  }),
  'pnpm-workspace.yaml': 'packages: ["packages/*"]\n',
  'packages/local/package.json': JSON.stringify({
    name: 'fixture-local',
    version: '1.0.0',
    main: 'index.cjs',
  }),
  'packages/local/index.cjs': "module.exports='loaded'",
  'pnpm-lock.yaml': `${manager}
---
lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      fixture-local:
        specifier: workspace:*
        version: link:packages/local
  packages/local: {}
`,
};

export function writeWorkspace(root: string) {
  for (const [path, text] of Object.entries(workspaceFiles)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}
