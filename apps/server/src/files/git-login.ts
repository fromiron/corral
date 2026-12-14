import { isGitBranchName } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';

const gitCommands = new Set(['commit', 'fetch', 'pull', 'push', 'ls-remote', 'var']);
const prCommands = new Set(['list', 'view', 'checks', 'create']);

export function assertGitLoginCommand(program: string, args: string[]) {
  const [command, action] = args;
  if (program === 'git' && command && gitCommands.has(command)) return;
  if (program === 'gh') {
    if (command === 'auth' && action === 'status' && args.length === 2) return;
    if (
      command === 'api' &&
      action === 'user' &&
      args.length === 4 &&
      (args[2] === '--jq' || args[2] === '-q') &&
      args[3] === '.login'
    )
      return;
    if (command === 'repo' && action === 'view') return;
    if (command === 'pr' && action && prCommands.has(action)) {
      if (action !== 'create') return;
      const index = args.findIndex((arg) => arg === '--base' || arg === '-B');
      if (index > 1 && isGitBranchName(args[index + 1] ?? '')) return;
      throw new ToolRefusal(
        'CAPABILITY_DENIED',
        'Specify the confirmed target branch with --base for gh pr create',
      );
    }
  }
  throw new ToolRefusal(
    'CAPABILITY_DENIED',
    'Use gitArgs only for Git commit, var and remote operations or gh auth status, api user --jq .login, repo view and pr list, view, checks, create',
  );
}

export function gitCommandLine(program: string, args: string[]) {
  const line = [
    program,
    ...args.map((arg) => (/^[a-zA-Z0-9_./:@=+-]+$/.test(arg) ? arg : JSON.stringify(arg))),
  ].join(' ');
  if (line.length > 32000) throw new ToolRefusal('CAPABILITY_DENIED', 'Git command too long');
  return line;
}
