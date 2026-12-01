// Valid semantic versions used on Langfuse turn metadata.
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Returns whether a metadata version is semver 0.6.0 or newer. */
export function isGatewayVersionAtLeast060(version: unknown): boolean {
  if (typeof version !== 'string') return false;
  const match = SEMVER_PATTERN.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1, 4).map(BigInt);
  return (
    major! > 0n ||
    (major === 0n && minor! > 6n) ||
    (major === 0n && minor === 6n && patch! > 0n) ||
    (major === 0n && minor === 6n && patch === 0n && match[4] === undefined)
  );
}
