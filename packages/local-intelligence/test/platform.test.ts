import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cpuThreads, dataBase, defaultLocalAiDir, runtimeTarget } from '../src/platform.ts';
import { testBundle } from './helpers.ts';

describe('platform', () => {
  it('uses physical cores, at most six', () => {
    expect(cpuThreads('x64', 12)).toBe(6);
    expect(cpuThreads('x64', 8)).toBe(4);
    expect(cpuThreads('x64', 32)).toBe(6);
    expect(cpuThreads('x64', 1)).toBe(1);
    expect(cpuThreads('arm64', 4)).toBe(4);
    expect(cpuThreads('arm64', 10)).toBe(6);
  });

  it('names a target only when the bundle ships a library for it', () => {
    const bundle = testBundle();
    expect(runtimeTarget(bundle, 'linux', 'x64')).toBe('linux-x64');
    expect(runtimeTarget(bundle, 'darwin', 'x64')).toBeNull();
  });

  it('keeps bundles in the OS data folder', () => {
    const base = dataBase({ XDG_DATA_HOME: '/data' }, 'linux', '/home/u');
    expect(base).toBe('/data');
    expect(defaultLocalAiDir(base)).toBe(join('/data', 'corral', 'local-ai'));
    expect(dataBase({}, 'darwin', '/Users/u')).toBe(
      join('/Users/u', 'Library', 'Application Support'),
    );
    expect(dataBase({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\U')).toBe('C:\\L');
  });
});
