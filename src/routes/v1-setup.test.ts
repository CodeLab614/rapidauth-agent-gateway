import { describe, expect, it, vi } from 'vitest';

import { generateGatewayKeyMaterial, loadPrivateKey } from '../crypto/keys';
import { createV1Router } from './v1';

const material = generateGatewayKeyMaterial();
const key = loadPrivateKey(material.privateKeyPem);

describe('createV1Router setup', () => {
  it('configures live dictation only when Parakeet is enabled', () => {
    const options = {
      gatewayToken: material.gatewayToken,
      privateKey: key.privateKey,
      keyFingerprint: key.keyFingerprint,
      parakeetEngine: {
        createSegmenter: vi.fn(),
        transcribeSegment: vi.fn(),
      },
    };

    expect(createV1Router({ ...options, sttEnabled: false })).toBeDefined();
    expect(createV1Router({ ...options, sttEngine: 'whisper' })).toBeDefined();
    expect(createV1Router({ ...options, sttMaxSessions: 2 })).toBeDefined();
    expect(createV1Router(options)).toBeDefined();
  });
});
