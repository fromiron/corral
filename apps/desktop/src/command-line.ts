import { isAbsolute, join } from 'node:path';

const HELP = `Usage: corral [options]

  --data-dir=<absolute path>  Keep Corral's data in the playbook-profile subfolder
  --mock-only                 Start without model connections
  --version                   Print the version and exit
  --help                      Print this help and exit
`;

export function commandLineReply(argv: readonly string[], version: string): string | null {
  const args = argv.slice(1);
  if (args.includes('--version')) return `Corral ${version}\n`;
  if (args.includes('--help')) return HELP;
  return null;
}

export function desktopProfilePath(argv: readonly string[], defaultRoot: string): string {
  const dataArg = argv
    .slice(1)
    .find((arg) => arg.startsWith('--data-dir='))
    ?.slice(11);
  return join(dataArg && isAbsolute(dataArg) ? dataArg : defaultRoot, 'playbook-profile');
}
