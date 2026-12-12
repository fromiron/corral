import { homedir } from 'node:os';
import * as NodePath from 'node:path';

export interface AcpEnvironmentVariable {
  readonly name: string;
  readonly value: unknown;
}

export type AcpEnvironment = ReadonlyArray<AcpEnvironmentVariable>;

export function expandHomePath(value: string, home: string): string {
  if (!value) return value;
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return NodePath.join(home, value.slice(2));
  }
  return value;
}

const HOME_PATH_VARIABLES = new Set(['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'GROK_HOME']);

export function expandHomeVariable(name: string, value: string, home: string): string {
  return HOME_PATH_VARIABLES.has(name) ? expandHomePath(value, home) : value;
}

export function mergeAgentEnvironment(
  environment: AcpEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
  host: { readonly home: string; readonly platform: NodeJS.Platform } = {
    home: homedir(),
    platform: process.platform,
  },
): NodeJS.ProcessEnv {
  if (!environment || environment.length === 0) {
    return baseEnv;
  }

  const windows = host.platform === 'win32';
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  for (const variable of environment) {
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    if (typeof variable.value !== 'string') delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, host.home);
  }
  return next;
}
