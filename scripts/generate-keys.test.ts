import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  computePublicKeyFingerprint,
  decryptApiKey,
  encryptApiKey,
  generateGatewayKeyMaterial,
  loadPrivateKey,
} from '../src/crypto/keys';
import { normalizePem, parseGatewayEnv } from '../src/env';
import { formatGeneratedKeyOutput, isDirectExecution, runGenerateKeysCli } from './generate-keys';

function extractQuotedEnvValue(output: string, key: string): string {
  const match = output.match(new RegExp(`^${key}="([^"]+)"$`, 'm'));
  if (!match || match[1] === undefined) {
    throw new Error(`Missing env entry for ${key}`);
  }
  return match[1];
}

describe('scripts/generate-keys', () => {
  describe('formatGeneratedKeyOutput', () => {
    it('formats ready-to-copy env sections that round-trip cleanly through gateway parsers and crypto', () => {
      const material = generateGatewayKeyMaterial();
      const output = formatGeneratedKeyOutput(material);

      expect(output).toContain(`# keyFingerprint: ${material.keyFingerprint}`);
      expect(output).toContain('# rapidauth-agent-gateway (.env)');
      expect(output).toContain('# rapidauth-plugin-agent / RapidAuth (.env)');
      expect(output).toContain('AGENT_GATEWAY_URL="http://localhost:4100"');
      expect(output.endsWith('\n')).toBe(true);

      const gatewayToken = extractQuotedEnvValue(output, 'AGENT_GATEWAY_TOKEN');
      const escapedPrivateKey = extractQuotedEnvValue(output, 'AGENT_KEYS_PRIVATE_KEY');
      const escapedPublicKey = extractQuotedEnvValue(output, 'AGENT_KEYS_PUBLIC_KEY');

      expect(gatewayToken).toBe(material.gatewayToken);
      expect(escapedPrivateKey).toContain('\\n');
      expect(escapedPrivateKey).not.toContain('\n');
      expect(escapedPublicKey).toContain('\\n');
      expect(escapedPublicKey).not.toContain('\n');

      const parsedEnv = parseGatewayEnv({
        AGENT_GATEWAY_TOKEN: gatewayToken,
        AGENT_KEYS_PRIVATE_KEY: escapedPrivateKey,
      });
      const loaded = loadPrivateKey(parsedEnv.privateKeyPem);
      expect(loaded.keyFingerprint).toBe(material.keyFingerprint);
      expect(computePublicKeyFingerprint(normalizePem(escapedPublicKey))).toBe(
        material.keyFingerprint,
      );

      const sampleApiKey = 'sk-test-roundtrip-0123456789';
      const encrypted = encryptApiKey(escapedPublicKey, sampleApiKey);
      expect(decryptApiKey(loaded.privateKey, encrypted)).toBe(sampleApiKey);
    });
  });

  describe('isDirectExecution', () => {
    it('returns true only when the entry argument resolves to the module URL path', () => {
      const scriptPath = resolve('scripts/generate-keys.ts');
      const scriptUrl = pathToFileURL(scriptPath).href;

      expect(isDirectExecution(scriptUrl, scriptPath)).toBe(true);
      expect(isDirectExecution(scriptUrl, 'scripts/generate-keys.ts')).toBe(true);
      expect(isDirectExecution(scriptUrl, 'scripts/other-script.ts')).toBe(false);
      expect(isDirectExecution(scriptUrl, '')).toBe(false);
      expect(isDirectExecution(scriptUrl, undefined)).toBe(false);
    });
  });

  describe('runGenerateKeysCli', () => {
    it('writes formatted key material to a provided writer', () => {
      let written = '';
      const material = runGenerateKeysCli((chunk) => {
        written += chunk;
      });

      expect(written).toBe(formatGeneratedKeyOutput(material));
      expect(written).toContain(`# keyFingerprint: ${material.keyFingerprint}`);
    });

    it('writes to process.stdout when no custom writer is passed', () => {
      const chunks: string[] = [];
      const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        chunks.push(String(chunk));
        return true;
      });

      try {
        const material = runGenerateKeysCli();
        expect(stdoutSpy).toHaveBeenCalledTimes(1);
        expect(chunks.join('')).toBe(formatGeneratedKeyOutput(material));
      } finally {
        stdoutSpy.mockRestore();
      }
    });
  });
});
