import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  canonicalJson,
  LEGACY_PROOF_ORIGIN,
  ProofAuthProfile,
  ProofOrigin,
} from '@corral/contracts';
import { redactCredentials } from '@corral/core';
import { z } from 'zod';

const keyPath = { keyPath: z.string().optional(), keyPathArray: z.array(z.string()).optional() };
const Db = z.strictObject({
  name: z.string(),
  version: z.int().positive(),
  stores: z.array(
    z.strictObject({
      name: z.string(),
      autoIncrement: z.boolean(),
      ...keyPath,
      records: z.array(z.strictObject({ key: z.json().optional(), value: z.json() })),
      indexes: z.array(
        z.strictObject({
          name: z.string(),
          ...keyPath,
          unique: z.boolean(),
          multiEntry: z.boolean(),
        }),
      ),
    }),
  ),
});
export const ProofStorageState = z.strictObject({
  cookies: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(256),
        value: z.string().max(8192),
        domain: z.string(),
        path: z.string().startsWith('/'),
        expires: z.number(),
        httpOnly: z.boolean(),
        secure: z.boolean(),
        sameSite: z.enum(['Strict', 'Lax', 'None']),
      }),
    )
    .max(64),
  origins: z
    .array(
      z.strictObject({
        origin: ProofOrigin,
        localStorage: z.array(z.strictObject({ name: z.string(), value: z.string() })).max(16),
        indexedDB: z.array(Db).max(16).optional(),
      }),
    )
    .max(1),
});

const Login = z.strictObject({
  origin: ProofOrigin,
  storageState: ProofStorageState,
  signedInText: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine((text) => redactCredentials(text) === text),
});
export type ProofLogin = z.infer<typeof Login>;
export interface ProofAuthScope {
  projectId: string;
  sessionId: string;
  bindingId: string;
  copyGeneration: number;
  scenarioId: string;
  scenarioRevision: number;
  fingerprint: string;
}
const Stored = Login.extend({ profile: ProofAuthProfile, binding: z.string().length(64) });
const MAX_BYTES = 1024 * 1024;
const digest = (value: unknown) => createHash('sha256').update(canonicalJson(value)).digest('hex');
const unique = (names: string[]) => new Set(names).size === names.length;
function valid(login: ProofLogin, now: number) {
  const { cookies, origins } = login.storageState;
  const host = new URL(login.origin).hostname;
  const data = origins[0];
  return (
    (!data ||
      (data.origin === login.origin &&
        unique(data.localStorage.map((value) => value.name)) &&
        unique((data.indexedDB ?? []).map((db) => db.name)))) &&
    (cookies.length > 0 || !!data?.localStorage.length || !!data?.indexedDB?.length) &&
    unique(cookies.map((cookie) => JSON.stringify([cookie.name, cookie.domain, cookie.path]))) &&
    cookies.every(
      (cookie) =>
        (cookie.domain === host || cookie.domain === '.' + host) &&
        (cookie.expires === -1 || cookie.expires * 1000 > now) &&
        (cookie.sameSite !== 'None' || cookie.secure) &&
        (!cookie.secure || login.origin !== LEGACY_PROOF_ORIGIN) &&
        (!cookie.name.startsWith('__Host-') ||
          (cookie.domain === host && cookie.path === '/' && cookie.secure)) &&
        (!cookie.name.startsWith('__Secure-') || cookie.secure),
    )
  );
}

export class ProofAuthStore {
  private readonly root: string;
  private readonly now: () => number;
  private readonly nextId: () => string;
  constructor(root: string, now: () => number, nextId = () => `auth_${randomUUID()}` as string) {
    this.root = root;
    this.now = now;
    this.nextId = nextId;
  }
  private path(scope: ProofAuthScope) {
    return join(
      this.root,
      digest(scope.projectId),
      digest(scope.sessionId),
      digest(scope.scenarioId) + '.json',
    );
  }
  private checkDirectory(directory: string) {
    const info = lstatSync(directory);
    if (!info.isDirectory() || (process.platform !== 'win32' && (info.mode & 0o077) !== 0))
      throw new Error();
  }
  save(scope: ProofAuthScope, raw: unknown): ProofAuthProfile {
    try {
      const now = this.now();
      const login = Login.parse(raw);
      if (!valid(login, now)) throw new Error();
      const expiresAt = Math.min(
        now + 86400_000,
        ...login.storageState.cookies.filter((c) => c.expires !== -1).map((c) => c.expires * 1000),
      );
      const profile = ProofAuthProfile.parse({
        profileId: this.nextId(),
        origin: login.origin,
        scenarioId: scope.scenarioId,
        scenarioRevision: scope.scenarioRevision,
        expiresAt: new Date(expiresAt).toISOString(),
      });
      const path = this.path(scope);
      const body = JSON.stringify({ ...login, profile, binding: digest(scope) });
      if (Buffer.byteLength(body) > MAX_BYTES) throw new Error();
      for (const dir of [this.root, dirname(dirname(path)), dirname(path)]) {
        mkdirSync(dir, { mode: 0o700, recursive: true });
        this.checkDirectory(dir);
      }
      const scratch = path + '.' + randomUUID();
      try {
        writeFileSync(scratch, body, { mode: 0o600, flag: 'wx' });
        renameSync(scratch, path);
      } finally {
        rmSync(scratch, { force: true });
      }
      return profile;
    } catch {
      throw new Error('Test sign-in unavailable');
    }
  }
  read(scope: ProofAuthScope, profileId?: string): z.infer<typeof Stored> | null {
    try {
      const path = this.path(scope);
      for (const dir of [this.root, dirname(dirname(path)), dirname(path)])
        this.checkDirectory(dir);
      const info = lstatSync(path);
      if (
        !info.isFile() ||
        info.size > MAX_BYTES ||
        (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
      )
        return null;
      const stored = Stored.parse(JSON.parse(readFileSync(path, 'utf8')));
      const { profile } = stored;
      if (
        stored.binding !== digest(scope) ||
        profile.scenarioId !== scope.scenarioId ||
        profile.scenarioRevision !== scope.scenarioRevision ||
        profile.origin !== stored.origin ||
        (profileId && profile.profileId !== profileId)
      )
        return null;
      const now = this.now();
      if (Date.parse(profile.expiresAt) <= now || !valid(stored, now)) {
        if (profileId) rmSync(path, { force: true });
        return null;
      }
      return stored;
    } catch {
      return null;
    }
  }
  describe(scope: ProofAuthScope) {
    return this.read(scope)?.profile ?? null;
  }
  forget(scope: ProofAuthScope, profileId: string) {
    if (!this.read(scope, profileId)) return false;
    rmSync(this.path(scope), { force: true });
    return true;
  }
  removeSession(projectId: string, sessionId: string) {
    rmSync(join(this.root, digest(projectId), digest(sessionId)), { recursive: true, force: true });
  }
  removeProject(projectId: string) {
    rmSync(join(this.root, digest(projectId)), { recursive: true, force: true });
  }
}

export function matchesLogin(
  login: ProofLogin,
  actual: Awaited<ReturnType<import('playwright').BrowserContext['storageState']>>,
) {
  const origin = actual.origins.find((item) => item.origin === login.origin) as
    | (typeof login.storageState.origins)[number]
    | undefined;
  const expected = login.storageState.origins[0];
  return (
    login.storageState.cookies.every((item) =>
      actual.cookies.some(
        (c) =>
          c.name === item.name &&
          c.value === item.value &&
          c.domain === item.domain &&
          c.path === item.path &&
          c.secure === item.secure &&
          c.httpOnly === item.httpOnly &&
          c.sameSite === item.sameSite &&
          Math.trunc(c.expires) === Math.trunc(item.expires),
      ),
    ) &&
    (!expected ||
      (expected.localStorage.every((item) =>
        origin?.localStorage.some((c) => c.name === item.name && c.value === item.value),
      ) &&
        (expected.indexedDB ?? []).every((db) =>
          origin?.indexedDB?.some((c) => c.name === db.name && digest(c) === digest(db)),
        )))
  );
}
