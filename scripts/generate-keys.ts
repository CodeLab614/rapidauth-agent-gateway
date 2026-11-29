import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generateGatewayKeyMaterial, type GeneratedKeyMaterial } from '../src/crypto/keys';
import { DEFAULT_GATEWAY_PORT, normalizePem } from '../src/env';

// Default local gateway URL suggested for rapidauth-plugin-agent configuration.
const DEFAULT_GATEWAY_URL = `http://localhost:${DEFAULT_GATEWAY_PORT}`;

/**
 * Encodes a PEM key into a single-line string with literal `\n` escapes suitable
 * for double-quoted `.env` entries.
 */
function encodePemForEnv(pem: string): string {
  return normalizePem(pem).replace(/\n/g, '\\n');
}

/**
 * Formats newly generated gateway key material into ready-to-copy `.env` blocks
 * for both `rapidauth-agent-gateway` and `rapidauth-plugin-agent` / RapidAuth.
 */
export function formatGeneratedKeyOutput(material: GeneratedKeyMaterial): string {
  const escapedPrivateKey = encodePemForEnv(material.privateKeyPem);
  const escapedPublicKey = encodePemForEnv(material.publicKeyPem);

  return [
    '# RapidAuth Agent Gateway key material',
    `# keyFingerprint: ${material.keyFingerprint}`,
    '',
    '# rapidauth-agent-gateway (.env)',
    `AGENT_GATEWAY_TOKEN="${material.gatewayToken}"`,
    `AGENT_KEYS_PRIVATE_KEY="${escapedPrivateKey}"`,
    '',
    '# rapidauth-plugin-agent / RapidAuth (.env)',
    `AGENT_GATEWAY_URL="${DEFAULT_GATEWAY_URL}"`,
    `AGENT_GATEWAY_TOKEN="${material.gatewayToken}"`,
    `AGENT_KEYS_PUBLIC_KEY="${escapedPublicKey}"`,
    '',
  ].join('\n');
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
 * Generates fresh gateway key material and writes the formatted `.env` output.
 */
export function runGenerateKeysCli(
  write: (output: string) => void = (output) => {
    process.stdout.write(output);
  },
): GeneratedKeyMaterial {
  const material = generateGatewayKeyMaterial();
  write(formatGeneratedKeyOutput(material));
  return material;
}

/* v8 ignore start */
if (isDirectExecution(import.meta.url, process.argv[1])) {
  runGenerateKeysCli();
}
/* v8 ignore stop */
