import { createHash } from 'node:crypto';
import { canonicalJson, ImageGenerationProfile } from '@corral/contracts';
import type { Db } from '@corral/storage-sqlite';
import type { ModelRegistry } from '../models/registry.ts';
import type { ResolvedImageProfile } from './service.ts';

export class ImageProfileStore {
  private readonly db: Db;
  private readonly selectProfiles;
  private readonly registry: () => ModelRegistry | null;
  constructor(db: Db, registry: () => ModelRegistry | null) {
    this.db = db;
    this.registry = registry;
    this.selectProfiles = db.prepare<[], { config_json: string }>(
      'SELECT config_json FROM image_generation_profiles ORDER BY profile_id',
    );
  }
  list(): ImageGenerationProfile[] {
    return this.selectProfiles
      .all()
      .map((row) => ImageGenerationProfile.parse(JSON.parse(row.config_json)));
  }
  listWithStatuses() {
    const profiles = this.list();
    const statuses = Object.fromEntries(
      profiles.map((profile) => {
        const available = this.resolveProfile(profile) !== null;
        const reason = available
          ? null
          : 'Requires a configured OpenAI or compatible model profile with an API key; subscription sign-ins are unsupported.';
        return [profile.profileId, { available, reason }] as const;
      }),
    );
    return { profiles, statuses };
  }
  put(raw: unknown): ImageGenerationProfile {
    const profile = ImageGenerationProfile.omit({ bindingHash: true }).parse(raw);
    this.db
      .prepare(
        'INSERT INTO image_generation_profiles VALUES (?,?) ON CONFLICT(profile_id) DO UPDATE SET config_json=excluded.config_json',
      )
      .run(profile.profileId, canonicalJson(profile));
    return profile;
  }
  remove(profileId: string): void {
    this.db.prepare('DELETE FROM image_generation_profiles WHERE profile_id=?').run(profileId);
  }
  resolve(profileId: string): ResolvedImageProfile | null {
    const profile = this.list().find((candidate) => candidate.profileId === profileId);
    return profile ? this.resolveProfile(profile) : null;
  }
  private resolveProfile(profile: ImageGenerationProfile): ResolvedImageProfile | null {
    const registry = this.registry();
    if (!registry) return null;
    const model = registry.resolve(profile.modelProfileId, 'live');
    if (!model.ok || model.snapshot.auth !== 'api_key') return null;
    const endpoint = registry.endpointOf(model.snapshot);
    if (!endpoint && model.snapshot.provider !== 'openai') return null;
    const baseUrl = endpoint?.baseUrl ?? 'https://api.openai.com/v1';
    if (endpoint?.keyless) return null;
    const { provider, modelId, auth } = model.snapshot;
    const bindingHash = createHash('sha256')
      .update(canonicalJson({ provider, modelId: modelId ?? null, auth, baseUrl }))
      .digest('hex');
    return {
      profile: { ...profile, bindingHash },
      baseUrl,
      apiKey: async () => (await registry.credentials(model.snapshot)) ?? undefined,
    };
  }
}
