import { describe, expect, it, vi } from 'vitest';

import { encryptApiKey, generateGatewayKeyMaterial, loadPrivateKey } from '../crypto/keys';
import { dictate, DictationUnavailableError, type DictationRequest } from './dictate';
import type { Transcriber } from './transcriber';

const material = generateGatewayKeyMaterial();
const key = loadPrivateKey(material.privateKeyPem);
const encryptedKey = encryptApiKey(material.publicKeyPem, 'sk-super-secret-key-value');
const defaults = { openaiModel: 'o', googleModel: 'g' };

const base: DictationRequest = {
  samples: new Float32Array(2),
  wav: new Uint8Array(2),
};

/** Builds a local transcriber fake. */
function local(): Transcriber {
  return {
    transcribe: vi.fn(async () => ({ text: 'local text', language: 'es' as const })),
    warmup: vi.fn(async () => undefined),
  };
}

describe('dictate', () => {
  it('uses local Whisper when no provider is requested', async () => {
    const cloud = vi.fn();

    const result = await dictate(
      { privateKey: key.privateKey, local: local(), defaults, cloud },
      base,
    );

    expect(result).toEqual({ text: 'local text', language: 'es', engine: 'local' });
    expect(cloud).not.toHaveBeenCalled();
  });

  it('transcribes with the provider using the decrypted key', async () => {
    const cloud = vi.fn(async () => 'cloud text');
    const request = { ...base, provider: 'openai' as const, encryptedKey, language: 'en' as const };

    const result = await dictate(
      { privateKey: key.privateKey, local: local(), defaults, cloud },
      request,
    );

    expect(result).toEqual({ text: 'cloud text', language: 'en', engine: 'openai' });
    expect(cloud).toHaveBeenCalledWith({
      provider: 'openai',
      apiKey: 'sk-super-secret-key-value',
      model: undefined,
      language: 'en',
      wav: base.wav,
      defaults,
    });
  });

  it('falls back to local without logging the key when the provider fails', async () => {
    const warn = vi.fn();
    const cloud = vi.fn(async () => {
      throw new Error('boom sk-super-secret-key-value');
    });
    const request = { ...base, provider: 'google' as const, encryptedKey };

    const result = await dictate(
      { privateKey: key.privateKey, local: local(), defaults, cloud, warn },
      request,
    );

    expect(result.engine).toBe('local');
    expect(warn).toHaveBeenCalledWith(
      'Dictation with google failed (Error); falling back to local',
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });

  it('falls back to local when the key cannot be decrypted', async () => {
    const warn = vi.fn();
    const cloud = vi.fn();
    const request = { ...base, provider: 'openai' as const, encryptedKey: 'AAAA' };

    const result = await dictate(
      { privateKey: key.privateKey, local: local(), defaults, cloud, warn },
      request,
    );

    expect(result.engine).toBe('local');
    expect(cloud).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('describes non-Error failures generically', async () => {
    const warn = vi.fn();
    const cloud = vi.fn(async () => Promise.reject('plain string'));
    const request = { ...base, provider: 'openai' as const, encryptedKey };

    await dictate({ privateKey: key.privateKey, local: local(), defaults, cloud, warn }, request);

    expect(warn).toHaveBeenCalledWith(
      'Dictation with openai failed (UnknownError); falling back to local',
    );
  });

  it('falls back to local when the provider cannot be used for the request', async () => {
    const cloud = vi.fn(async () => null);
    const request = { ...base, provider: 'openrouter' as const, encryptedKey };

    const result = await dictate(
      { privateKey: key.privateKey, local: local(), defaults, cloud },
      request,
    );

    expect(result.engine).toBe('local');
  });

  it('throws when the provider fails and local speech-to-text is disabled', async () => {
    const warn = vi.fn();
    const cloud = vi.fn(async () => {
      throw new Error('x');
    });
    const request = { ...base, provider: 'openai' as const, encryptedKey };

    await expect(
      dictate({ privateKey: key.privateKey, defaults, cloud, warn }, request),
    ).rejects.toBeInstanceOf(DictationUnavailableError);
  });

  it('throws when nothing is available', async () => {
    await expect(dictate({ privateKey: key.privateKey, defaults }, base)).rejects.toBeInstanceOf(
      DictationUnavailableError,
    );
  });

  it('logs with console.warn by default', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const request = { ...base, provider: 'openai' as const, encryptedKey: 'AAAA' };

    await dictate({ privateKey: key.privateKey, local: local(), defaults }, request);

    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
