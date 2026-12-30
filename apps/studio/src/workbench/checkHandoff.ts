import type { CheckRegistrationCandidate } from '@corral/contracts';

type Handoff = {
  reference: string;
  projectId: string;
  bindingId: string;
  checksRevision: number;
  candidates: readonly CheckRegistrationCandidate[];
  manifest?: boolean;
};
let held: Handoff | null = null;

export function holdCheck(
  handoff: Omit<Handoff, 'reference'>,
  reference = checkReference(),
): string {
  held = { ...handoff, reference };
  return reference;
}

export const checkReference = () => 'candidate_' + crypto.randomUUID();

export function takeCheck(
  reference: string | undefined,
  projectId: string,
  bindingId: string,
  checksRevision: number,
) {
  if (!reference || !held || held.reference !== reference) return null;
  const offered = held;
  held = null;
  return offered.projectId === projectId &&
    offered.bindingId === bindingId &&
    offered.checksRevision === checksRevision
    ? offered
    : null;
}

export const dropCheck = () => {
  held = null;
};
