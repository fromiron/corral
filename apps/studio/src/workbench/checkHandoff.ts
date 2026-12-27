import type { CheckRegistrationCandidate } from '@corral/contracts';

type Handoff = {
  reference: string;
  projectId: string;
  bindingId: string;
  candidate: CheckRegistrationCandidate;
};
let held: Handoff | null = null;

export function holdCheck(handoff: Omit<Handoff, 'reference'>): string {
  held = { ...handoff, reference: `candidate_${crypto.randomUUID()}` };
  return held.reference;
}

export function takeCheck(reference: string | undefined, projectId: string, bindingId: string) {
  const offered = held;
  held = null;
  return offered &&
    offered.reference === reference &&
    offered.projectId === projectId &&
    offered.bindingId === bindingId
    ? offered.candidate
    : null;
}

export const dropCheck = () => {
  held = null;
};
