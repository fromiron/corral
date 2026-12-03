const HELP = `Usage: corral [options]

  --data-dir=<absolute path>  Keep Corral's data in this folder
  --mock-only                 Start without model connections
  --version                   Print the version and exit
  --help                      Print this help and exit
`;

/** What to print and exit with instead of starting the app, or null to start it. */
export function commandLineReply(argv: readonly string[], version: string): string | null {
  const args = argv.slice(1);
  if (args.includes('--version')) return `Corral ${version}\n`;
  if (args.includes('--help')) return HELP;
  return null;
}
