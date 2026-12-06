import Ajv from 'ajv';
import { prerelease, valid } from 'semver';
import spdxSchema from './spdx.schema.json' with { type: 'json' };

export const SOURCE_PORTS = [
  {
    name: '@corral/pi-runtime-port',
    version: '0.0.0',
    license: 'LGPL-3.0-only',
    path: 'packages/pi-runtime-port',
    repository: 'vastsa/pi-desktop',
    commit: '1a812ed7b84e0bd1b117080eb4e51c76eba35d48',
  },
  {
    name: 'deepseek-harness-port',
    version: '0.0.0',
    license: 'MIT',
    path: 'packages/adapter-pi/src/ported/dsh',
    repository: 'deepseek-ai/deepseek-harness',
    commit: '22ddee3792402c3e70ec5f86a63c3e3e895a2f60',
  },
] as const;

// Exact expressions reviewed for this pinned tree; an unfamiliar expression blocks release.
const REVIEWED = new Set([
  'MIT',
  'Apache-2.0',
  'MPL-2.0',
  // DOMPurify 3.4.15 offers either already-reviewed license; its Apache-2.0 terms apply.
  '(MPL-2.0 OR Apache-2.0)',
  'MIT OR Apache-2.0',
  'MIT-0',
  'BSD-3-Clause',
  'ISC',
  'CC-BY-4.0',
  'BSD-2-Clause',
  'Unlicense',
  'BlueOak-1.0.0',
  'CC0-1.0',
  '0BSD',
  // type-fest via electron-builder → @electron/get → global-agent → serialize-error. Either
  // license is permissive; the MIT terms apply.
  '(MIT OR CC0-1.0)',
  // electron-builder's argparse / filename utilities, reviewed for the Linux build tool graph.
  'Python-2.0',
  'WTFPL OR ISC',
  'WTFPL',
  '(WTFPL OR MIT)',
  // The bundled Inter, JetBrains Mono, Geist Mono and Pretendard variable fonts
  // (@fontsource-variable/*, pretendard); shipped with the app, not sold alone.
  'OFL-1.1',
]);

export interface LicensedPackage {
  name: string;
  versions: string[];
  paths?: string[];
}
export interface ReviewedPrerelease {
  name: string;
  version: string;
  license: string;
}

export function assertReviewedVersion(
  name: string,
  version: string,
  license: string,
  reviewed: readonly ReviewedPrerelease[],
) {
  if (valid(version) !== version) throw new Error(`Invalid package version: ${name}@${version}`);
  if (
    prerelease(version) &&
    !reviewed.some(
      (entry) => entry.name === name && entry.version === version && entry.license === license,
    )
  )
    throw new Error(`Unreviewed prerelease: ${name}@${version}`);
}
export const GATES = [
  'dependencies',
  'contracts',
  'lint',
  'typecheck',
  'tests',
  'release-tests',
  'build',
  'e2e',
  'demo-production',
  'performance',
  'inventory',
] as const;
export type Gate = (typeof GATES)[number];
const BROWSER_SUITES: readonly Gate[] = ['e2e', 'demo-production', 'performance'];
export const CORE_GATES: readonly Gate[] = GATES.filter((gate) => !BROWSER_SUITES.includes(gate));
export interface ReleaseEvidence {
  candidate: string;
  gates: Record<string, { status: string; completedAt: string }>;
  live?: {
    candidate: string;
    passed: boolean;
    completedAt: string;
    callsCap: number;
    outputTokensPerCall: number;
  };
}

const PINNED_LICENSES = [
  {
    name: 'elkjs',
    version: '0.12.2',
    reported: 'EPL-2.0 OR GPL-3.0-or-later',
    license: 'EPL-2.0 OR GPL-3.0-or-later',
  },
  {
    name: 'victory-vendor',
    version: '38.1.1',
    reported: 'MIT AND ISC AND BSD-3-Clause',
    license: 'MIT AND ISC AND BSD-3-Clause',
  },
  // No package.json license field; the pinned tarball includes the MIT text in ./license.
  { name: 'khroma', version: '2.1.0', reported: 'Unknown', license: 'MIT' },
];

export function reviewedLicense(name: string, version: string, reported: string) {
  const normalized = reported === 'apache-2.0' ? 'Apache-2.0' : reported;
  if (
    REVIEWED.has(normalized) ||
    SOURCE_PORTS.some(
      (port) => port.name === name && port.version === version && port.license === normalized,
    )
  )
    return normalized;
  const pinned = PINNED_LICENSES.find(
    (pkg) => pkg.name === name && pkg.version === version && pkg.reported === reported,
  );
  if (pinned) return pinned.license;
  throw new Error(`Unreviewed license: ${reported} (${name}@${version})`);
}

export function createInventory(
  licenses: Record<string, LicensedPackage[]>,
  candidate: string,
  created: string,
  reviewedPrereleases: readonly ReviewedPrerelease[] = [],
) {
  const entries = Object.entries(licenses)
    .flatMap(([license, packages]) =>
      packages.flatMap((pkg) =>
        pkg.versions.map((version) => {
          const declared = reviewedLicense(pkg.name, version, license);
          assertReviewedVersion(pkg.name, version, license, reviewedPrereleases);
          return { name: pkg.name, version, license: declared };
        }),
      ),
    )
    .sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
  if (!entries.length) throw new Error('Empty license inventory');
  const packages = entries.map((entry, index) => {
    const port = SOURCE_PORTS.find(
      (port) => port.name === entry.name && port.version === entry.version,
    );
    return {
      SPDXID: `SPDXRef-Package-${index + 1}`,
      name: entry.name,
      versionInfo: entry.version,
      downloadLocation: port
        ? `https://github.com/${port.repository}/tree/${port.commit}`
        : `https://registry.npmjs.org/${entry.name}/-/${entry.name.split('/').at(-1)}-${entry.version}.tgz`,
      filesAnalyzed: false,
      licenseConcluded: 'NOASSERTION',
      licenseDeclared: entry.license,
      copyrightText: 'NOASSERTION',
      externalRefs: [
        {
          referenceCategory: 'PACKAGE-MANAGER',
          referenceType: 'purl',
          referenceLocator: port
            ? `pkg:github/${port.repository}@${port.commit}`
            : `pkg:npm/${entry.name.replace('@', '%40')}@${entry.version}`,
        },
      ],
    };
  });
  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: 'Corral installed dependency inventory',
    documentNamespace: `https://corral.invalid/spdx/${candidate}/${created.replace(/[^0-9]/g, '')}`,
    creationInfo: { created, creators: ['Tool: corral-release-inventory'] },
    comment:
      'Installed runtime and development dependencies on this platform; optional packages for other platforms are not installed. Exact source candidate is encoded in documentNamespace.',
    packages,
    relationships: packages.map((pkg) => ({
      spdxElementId: 'SPDXRef-DOCUMENT',
      relationshipType: 'DESCRIBES',
      relatedSpdxElement: pkg.SPDXID,
    })),
  };
}

export function assertSpdxDocument(document: unknown) {
  const validate = new Ajv({ allErrors: true }).compile(spdxSchema);
  if (!validate(document))
    throw new Error(
      `SPDX inventory fails the 2.3 schema: ${validate.errors?.map((error) => `${error.instancePath || '/'} ${error.message}`).join('; ')}`,
    );
}

export function verifyGates(evidence: ReleaseEvidence, candidate: string, gates: readonly Gate[]) {
  if (evidence.candidate !== candidate)
    throw new Error('Evidence candidate does not match current source');
  for (const gate of gates) {
    const result = evidence.gates[gate];
    if (result?.status !== 'passed' || !Number.isFinite(Date.parse(result.completedAt)))
      throw new Error(`Missing or failed gate: ${gate}`);
  }
}

export function verifyEvidence(evidence: ReleaseEvidence, candidate: string, requireLive = true) {
  verifyGates(evidence, candidate, GATES);
  if (
    requireLive &&
    (evidence.live?.passed !== true ||
      evidence.live.candidate !== candidate ||
      !Number.isFinite(Date.parse(evidence.live.completedAt)) ||
      !Number.isInteger(evidence.live.callsCap) ||
      evidence.live.callsCap < 1 ||
      evidence.live.callsCap > 10 ||
      !Number.isInteger(evidence.live.outputTokensPerCall) ||
      evidence.live.outputTokensPerCall < 1 ||
      evidence.live.outputTokensPerCall > 256)
  ) {
    throw new Error(
      'Missing bounded, passing live smoke evidence for this candidate; no paid call was made',
    );
  }
}
