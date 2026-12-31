// Whether the person opened or closed a run's work log in the conversation, by run and density.
// A virtualized timeline unmounts rows off screen, so the choice lives here rather than in the
// row's state. Memory only: a reload starts from the default again. The newest choices are kept.
import { forgetOnReset } from './viewMemory.ts';

const LIMIT = 200;
const choices = new Map<string, boolean>();
const answers = new Map<string, boolean>();

const key = (runId: string, part: string) => `${runId}\u0000${part}`;

function remember<T>(rows: Map<string, T>, id: string, value: T) {
  rows.delete(id);
  rows.set(id, value);
  if (rows.size > LIMIT) {
    const oldest = rows.keys().next().value;
    if (oldest !== undefined) rows.delete(oldest);
  }
}

export function processChoice(runId: string, density: string): boolean | null {
  return choices.get(key(runId, density)) ?? null;
}

export function chooseProcess(runId: string, density: string, open: boolean) {
  remember(choices, key(runId, density), open);
}

export function wasFoldable(runId: string, version: string) {
  return answers.get(key(runId, version));
}

export function rememberFoldable(runId: string, version: string, foldable: boolean) {
  remember(answers, key(runId, version), foldable);
}

// The height a run's row last had on screen, so a row mounted again keeps it while its record
// is read again. Same memory rules as the choices.
const heights = new Map<string, number>();

export function rowHeight(runId: string): number | null {
  return heights.get(runId) ?? null;
}

export function keepRowHeight(runId: string, height: number) {
  if (heights.get(runId) === height) return;
  remember(heights, runId, height);
}

forgetOnReset(() => {
  choices.clear();
  answers.clear();
  heights.clear();
});
