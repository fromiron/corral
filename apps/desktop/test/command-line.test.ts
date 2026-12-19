import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandLineReply, desktopProfilePath } from '../src/command-line.ts';

describe('flags answered before the app starts', () => {
  it('prints the app version for --version', () => {
    expect(commandLineReply(['/opt/Corral/corral', '--version'], '0.0.1-alpha.1')).toBe(
      'Corral 0.0.1-alpha.1\n',
    );
  });
  it('lists the options for --help', () => {
    const help = commandLineReply(['corral', '--no-sandbox', '--help'], '1.2.3');
    for (const flag of ['--data-dir=', '--mock-only', '--version', '--help'])
      expect(help).toContain(flag);
  });
  it('lets every other argument start the app, Chromium switches included', () => {
    expect(commandLineReply(['corral'], '1.2.3')).toBeNull();
    expect(commandLineReply(['corral', '--data-dir=/tmp/x', '--mock-only'], '1.2.3')).toBeNull();
    expect(commandLineReply(['corral', '--no-sandbox', '--unknown-flag'], '1.2.3')).toBeNull();
  });
  it('does not read the executable path as a flag', () => {
    expect(commandLineReply(['--version'], '1.2.3')).toBeNull();
  });
});

it('isolates the application state from earlier default and explicitly selected data folders', () => {
  const root = resolve('profile');
  const separate = resolve('other profile');
  const expected = join(root, 'playbook-profile');
  expect(desktopProfilePath(['corral'], root)).toBe(expected);
  expect(desktopProfilePath(['corral', '--data-dir=relative'], root)).toBe(expected);
  expect(desktopProfilePath(['corral', '--data-dir=' + separate], root)).toBe(
    join(separate, 'playbook-profile'),
  );
});
