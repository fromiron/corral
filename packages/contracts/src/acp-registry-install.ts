import { z } from 'zod';

const registryId = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9._-]*$/);
const version = z
  .string()
  .max(128)
  .regex(/^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/);

export const InstallAcpRegistryAgent = z.strictObject({ id: registryId, version });
export type InstallAcpRegistryAgent = z.infer<typeof InstallAcpRegistryAgent>;

export const AcpRegistryInstallation = InstallAcpRegistryAgent.extend({
  distribution: z.enum(['binary', 'npx', 'uvx']),
  integrity: z.enum(['sha256', 'registry']),
});
export type AcpRegistryInstallation = z.infer<typeof AcpRegistryInstallation>;

export const AcpRegistryListing = AcpRegistryInstallation.extend({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(1024),
});
export type AcpRegistryListing = z.infer<typeof AcpRegistryListing>;

export interface AcpRegistryCatalog {
  agents: AcpRegistryListing[];
}
