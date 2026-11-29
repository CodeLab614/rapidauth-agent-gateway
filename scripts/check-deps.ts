import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Matches an exact semver version without range prefixes such as `^`, `~`, `>`, or `*`.
const EXACT_SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// Dependency fields checked in package.json for pinned exact versions.
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

// Subset of package.json fields inspected by the dependency pin check.
export interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

// Describes a single dependency entry that does not use an exact version pin.
export interface DependencyPinViolation {
  section: (typeof DEPENDENCY_SECTIONS)[number];
  name: string;
  specifier: string;
}

/**
 * Checks whether a dependency version specifier is a pinned exact semver version.
 */
export function isExactVersion(specifier: string): boolean {
  return EXACT_SEMVER_PATTERN.test(specifier);
}

/**
 * Scans dependency sections in a parsed package.json manifest and returns any
 * entries whose version specifier is not pinned to an exact semver version.
 */
export function findUnpinnedDependencies(manifest: PackageManifest): DependencyPinViolation[] {
  const violations: DependencyPinViolation[] = [];

  for (const section of DEPENDENCY_SECTIONS) {
    const entries = manifest[section];
    if (!entries) {
      continue;
    }

    for (const [name, specifier] of Object.entries(entries)) {
      if (!isExactVersion(specifier)) {
        violations.push({ section, name, specifier });
      }
    }
  }

  return violations;
}

/**
 * Checks whether the current module URL matches the invoked CLI entrypoint path.
 */
export function isDirectExecution(metaUrl: string, entryArg: string | undefined): boolean {
  if (entryArg === undefined || entryArg === '') {
    return false;
  }

  return resolve(entryArg) === fileURLToPath(metaUrl);
}

/**
 * Reads package.json, validates that all dependencies are pinned to exact versions,
 * and returns exit code `0` on success or `1` when violations are found.
 */
export function runCheckDepsCli(
  packageJsonPath: string = resolve('package.json'),
  writeOut: (output: string) => void = (output) => {
    process.stdout.write(output);
  },
  writeErr: (output: string) => void = (output) => {
    process.stderr.write(output);
  },
): number {
  const raw = readFileSync(packageJsonPath, 'utf8');
  const manifest = JSON.parse(raw) as PackageManifest;
  const violations = findUnpinnedDependencies(manifest);

  if (violations.length === 0) {
    writeOut('All package.json dependency versions are pinned to exact versions.\n');
    return 0;
  }

  const lines = violations.map(
    (violation) => `- ${violation.section}.${violation.name}: "${violation.specifier}"`,
  );
  writeErr(`Found unpinned dependency versions in ${packageJsonPath}:\n${lines.join('\n')}\n`);
  return 1;
}

/* v8 ignore start */
if (isDirectExecution(import.meta.url, process.argv[1])) {
  process.exitCode = runCheckDepsCli();
}
/* v8 ignore stop */
