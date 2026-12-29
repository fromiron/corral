import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AuthOperationOptions,
  Credential,
  CredentialInfo,
  CredentialStore,
} from '@earendil-works/pi-ai';
import { z } from 'zod';
import { ensurePrivateDirectory, protectPrivatePaths } from '../private-files.ts';
import { credentialsDamaged } from '../startup-errors.ts';

// Pi's CredentialStore and Decisions keys share a 0600 file in a 0700 directory.
// Serialize changes per provider and replace the file atomically.

const credentialMap = z.record(
  z.string(),
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('api_key'),
      key: z.string().optional(),
      env: z.record(z.string(), z.string()).optional(),
    }),
    z.object({
      type: z.literal('oauth'),
      access: z.string(),
      refresh: z.string(),
      expires: z.number(),
    }),
  ]),
);

interface FileShape {
  version: 1;
  credentials: Record<string, Credential>;
}

// A slash cannot occur in a provider or endpoint ID.
export const decisionKeyId = (provider: string) => `decisions/${provider}`;

export interface ModelCredentialStore extends CredentialStore {
  moveToDecisions?(provider: string): Promise<boolean>;
}

export class FileCredentialStore implements CredentialStore {
  private readonly dir: string;
  private readonly file: string;
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(dir: string) {
    this.dir = dir;
    this.file = join(dir, 'credentials.json');
    // Upgrade files created by earlier Windows versions before reading their credentials.
    if (existsSync(this.file)) protectPrivatePaths([this.dir, this.file]);
  }

  async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
    options?.signal?.throwIfAborted();
    return this.load().credentials[providerId];
  }

  async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
    options?.signal?.throwIfAborted();
    return Object.entries(this.load().credentials).map(([providerId, c]) => ({
      providerId,
      type: c.type,
    }));
  }

  modify(
    providerId: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: AuthOperationOptions,
  ): Promise<Credential | undefined> {
    return this.serialize(providerId, async () => {
      options?.signal?.throwIfAborted();
      const data = this.load();
      const next = await fn(data.credentials[providerId]);
      options?.signal?.throwIfAborted();
      if (next === undefined) return data.credentials[providerId];
      // Re-read: another provider may have been written while `fn` ran.
      const latest = this.load();
      latest.credentials[providerId] = next;
      this.save(latest);
      return next;
    });
  }

  delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
    return this.serialize(providerId, async () => {
      options?.signal?.throwIfAborted();
      const data = this.load();
      delete data.credentials[providerId];
      this.save(data);
    });
  }

  moveToDecisions(provider: string): Promise<boolean> {
    return this.serialize(provider, async () => {
      const data = this.load();
      const current = data.credentials[provider];
      const target = decisionKeyId(provider);
      if (current?.type !== 'api_key' || !current.key || data.credentials[target]) return false;
      data.credentials[target] = current;
      delete data.credentials[provider];
      this.save(data);
      return true;
    });
  }

  private serialize<T>(providerId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(providerId) ?? Promise.resolve();
    const run = previous.then(task, task);
    this.chains.set(
      providerId,
      run.catch(() => {}),
    );
    return run;
  }

  private load(): FileShape {
    if (!existsSync(this.file)) return { version: 1, credentials: {} };
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf-8')) as FileShape;
      if (parsed.version !== 1 || !credentialMap.safeParse(parsed.credentials).success)
        throw new Error();
      return parsed;
    } catch {
      throw credentialsDamaged();
    }
  }

  private save(data: FileShape) {
    // Protect the parent before creating the temporary file, so its Windows ACL is private
    // from creation rather than only after the credential has already been written.
    ensurePrivateDirectory(this.dir);
    const tmp = `${this.file}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, this.file);
  }
}

/** A stable id for this installation, sent to OpenAI as its agent host id. */
export function installationId(dir: string): string {
  const file = join(dir, 'device-id');
  if (existsSync(file)) return readFileSync(file, 'utf-8').trim();
  ensurePrivateDirectory(dir);
  const id = randomUUID();
  writeFileSync(file, id, { mode: 0o600 });
  return id;
}
