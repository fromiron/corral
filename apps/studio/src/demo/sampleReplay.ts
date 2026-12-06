let loaded: Promise<unknown> | null = null;

export function sampleReplay(): Promise<unknown> {
  loaded ??= import('./sample-replay.json').then((module) => module.default as unknown);
  return loaded;
}
