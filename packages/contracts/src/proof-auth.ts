import { z } from 'zod';
import { Identifier } from './ids.ts';

export const PROOF_ORIGIN = 'http://proof.localhost';
export const LEGACY_PROOF_ORIGIN = 'http://proof.test';

export const ProofOrigin = z.string().refine((value) => {
  if (value === PROOF_ORIGIN || value === LEGACY_PROOF_ORIGIN) return true;
  const match = /^http:\/\/(?:localhost|127\.0\.0\.[12]):([1-9]\d{3,4})$/.exec(value);
  return !!match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535;
});
export const ProofAuthProfile = z.strictObject({
  profileId: Identifier,
  origin: ProofOrigin,
  scenarioId: Identifier,
  scenarioRevision: z.int().positive(),
  expiresAt: z.iso.datetime(),
});
export type ProofAuthProfile = z.infer<typeof ProofAuthProfile>;
const names = z
  .array(z.string().trim().min(1).max(120))
  .max(16)
  .refine((list) => list.length === new Set(list).size);
export const ProofAuthSelection = z
  .strictObject({
    bindingId: Identifier,
    copyGeneration: z.int().positive(),
    sessionId: Identifier,
    projectId: Identifier,
    scenarioId: Identifier,
    scenarioRevision: z.int().positive(),
    origin: ProofOrigin,
    signedInText: z.string().trim().min(1).max(128),
    cookies: names,
    localStorage: names,
    indexedDB: names,
  })
  .refine((s) => s.cookies.length + s.localStorage.length + s.indexedDB.length > 0);
export type ProofAuthSelection = z.infer<typeof ProofAuthSelection>;
