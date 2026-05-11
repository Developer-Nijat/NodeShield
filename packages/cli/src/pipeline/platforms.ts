// Cross-platform packaging table for `nodeshield package --target`.
//
// IMPORTANT: the Node version used for the target MUST match the host Node
// version. The SEA blob produced by `node --experimental-sea-config` is
// versioned to the V8 + Node it was generated with; injecting it into a
// different version will fail at startup.

export type TargetId =
  | 'linux-x64'
  | 'linux-arm64'
  | 'darwin-arm64'
  | 'darwin-x64'
  | 'win32-x64'
  | 'win32-arm64';

export interface PlatformSpec {
  target: TargetId;
  // "win32" matches Node's process.platform; the upstream Node download URL
  // uses "win" instead. This field is what goes into the URL.
  urlSlug: string;
  archiveExt: 'tar.gz' | 'zip';
  // Path of the node binary inside the extracted archive, relative to the
  // top-level extracted folder. Placeholder ${V} is replaced with the
  // version (without the leading "v") at runtime.
  innerBin: string;
  // Outer extension on the produced executable.
  exeExt: '' | '.exe';
  // postject needs --macho-segment-name on macOS Mach-O binaries.
  needsMachoSegment: boolean;
  // file(1) signature snippet we expect on the produced exe — used by the
  // Phase 5 acceptance test to validate cross-target output.
  expectedFileSnippet?: RegExp;
  // e_machine field of the ELF header (bytes 18-19, little-endian) for
  // ELF targets. 0x3E = x86-64, 0xB7 = AArch64.
  elfMachine?: number;
}

export const PLATFORMS: Record<TargetId, PlatformSpec> = {
  'linux-x64': {
    target: 'linux-x64',
    urlSlug: 'linux-x64',
    archiveExt: 'tar.gz',
    innerBin: 'node-v${V}-linux-x64/bin/node',
    exeExt: '',
    needsMachoSegment: false,
    expectedFileSnippet: /ELF.*x86-64/,
    elfMachine: 0x3e,
  },
  'linux-arm64': {
    target: 'linux-arm64',
    urlSlug: 'linux-arm64',
    archiveExt: 'tar.gz',
    innerBin: 'node-v${V}-linux-arm64/bin/node',
    exeExt: '',
    needsMachoSegment: false,
    expectedFileSnippet: /ELF.*aarch64|ELF.*ARM aarch64/,
    elfMachine: 0xb7,
  },
  'darwin-arm64': {
    target: 'darwin-arm64',
    urlSlug: 'darwin-arm64',
    archiveExt: 'tar.gz',
    innerBin: 'node-v${V}-darwin-arm64/bin/node',
    exeExt: '',
    needsMachoSegment: true,
    expectedFileSnippet: /Mach-O.*arm64/,
  },
  'darwin-x64': {
    target: 'darwin-x64',
    urlSlug: 'darwin-x64',
    archiveExt: 'tar.gz',
    innerBin: 'node-v${V}-darwin-x64/bin/node',
    exeExt: '',
    needsMachoSegment: true,
    expectedFileSnippet: /Mach-O.*x86_64/,
  },
  'win32-x64': {
    target: 'win32-x64',
    urlSlug: 'win-x64',
    archiveExt: 'zip',
    innerBin: 'node-v${V}-win-x64/node.exe',
    exeExt: '.exe',
    needsMachoSegment: false,
    expectedFileSnippet: /PE32\+|PE.*executable.*x86-64|PE.*executable.*Windows/i,
  },
  'win32-arm64': {
    target: 'win32-arm64',
    urlSlug: 'win-arm64',
    archiveExt: 'zip',
    innerBin: 'node-v${V}-win-arm64/node.exe',
    exeExt: '.exe',
    needsMachoSegment: false,
    expectedFileSnippet: /PE32\+|PE.*executable/i,
  },
};

export function hostTarget(): TargetId {
  const plat = process.platform;
  const arch = process.arch;
  const key = `${plat}-${arch}` as TargetId;
  if (key in PLATFORMS) return key;
  throw new Error(`Unsupported host platform/arch: ${plat}/${arch}`);
}

export function isHostTarget(target: TargetId): boolean {
  return target === hostTarget();
}

export function resolveTarget(input: string | undefined): TargetId {
  if (!input || input === 'host') return hostTarget();
  if (!(input in PLATFORMS)) {
    const valid = Object.keys(PLATFORMS).join(', ');
    throw new Error(`Unknown target "${input}". Valid: ${valid}, host`);
  }
  return input as TargetId;
}

export function nodeDownloadUrl(version: string, spec: PlatformSpec): string {
  const v = version.startsWith('v') ? version.slice(1) : version;
  return `https://nodejs.org/dist/v${v}/node-v${v}-${spec.urlSlug}.${spec.archiveExt}`;
}

export function nodeInnerPath(version: string, spec: PlatformSpec): string {
  const v = version.startsWith('v') ? version.slice(1) : version;
  return spec.innerBin.replace('${V}', v);
}
