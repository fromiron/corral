import { readFileSync, statSync } from 'node:fs';

export class CliError extends Error {}

export function readInput(path: string, role: string, maximumBytes = 2 * 1024 * 1024): string {
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new CliError(
        role === 'The --input file'
          ? 'The --input file does not exist. To pass the brief as text, use --text <brief>.'
          : `${role} does not exist.`,
      );
    throw new CliError(`${role} cannot be read.`);
  }
  if (!stat.isFile()) throw new CliError(`${role} is not a file.`);
  if (stat.size > maximumBytes)
    throw new CliError(`${role} is larger than ${Math.round(maximumBytes / 1024 / 1024)} MiB.`);
  try {
    return readFileSync(path, 'utf8');
  } catch {
    throw new CliError(`${role} cannot be read.`);
  }
}

export function readJson(path: string, role: string, maximumBytes?: number): unknown {
  const text = readInput(path, role, maximumBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(`${role} is not valid JSON.`);
  }
}
