interface CommandPathOptions {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  terminal: boolean;
  timeoutMs?: number;
}

export function desktopCommandPath({ env }: CommandPathOptions) {
  return { initial: env.PATH, ready: Promise.resolve(env.PATH) };
}
