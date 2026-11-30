import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadVerifiedModel, ensureParakeetModels, SILERO_VAD_URL } from './parakeet-models';

// Temporary test cache directories removed after each test.
const cacheDirectories: string[] = [];

// Creates a unique temporary model cache directory.
async function makeCache(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'parakeet-model-test-'));
  cacheDirectories.push(path);
  return path;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    cacheDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe('ensureParakeetModels', () => {
  it('reuses complete cached models without downloading them again', async () => {
    const cacheDir = await makeCache();
    const modelDir = join(cacheDir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
    await mkdir(modelDir);
    await Promise.all([
      writeFile(join(modelDir, 'encoder.int8.onnx'), 'encoder'),
      writeFile(join(modelDir, 'decoder.int8.onnx'), 'decoder'),
      writeFile(join(modelDir, 'joiner.int8.onnx'), 'joiner'),
      writeFile(join(modelDir, 'tokens.txt'), 'tokens'),
      writeFile(join(cacheDir, 'silero_vad.onnx'), 'vad'),
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const paths = await ensureParakeetModels(cacheDir);

    expect(paths.encoder).toBe(join(modelDir, 'encoder.int8.onnx'));
    expect(paths.vad).toBe(join(cacheDir, 'silero_vad.onnx'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removes temporary files and rejects an invalid model archive checksum', async () => {
    const cacheDir = await makeCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('bad model')),
    );

    await expect(ensureParakeetModels(cacheDir)).rejects.toThrow('Speech model checksum mismatch');
    const files = await import('node:fs/promises').then(({ readdir }) => readdir(cacheDir));
    expect(files).toEqual([]);
  });

  it('atomically installs extracted Parakeet files and the verified VAD model', async () => {
    const cacheDir = await makeCache();
    const download = vi.fn(async (url: string, destination: string) => {
      await writeFile(destination, url === SILERO_VAD_URL ? 'vad model' : 'archive');
    });
    const extract = vi.fn(async (_archive: string, staging: string) => {
      const modelDir = join(staging, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
      await mkdir(modelDir);
      await Promise.all(
        ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].map((file) =>
          writeFile(join(modelDir, file), file),
        ),
      );
    });

    const paths = await ensureParakeetModels(cacheDir, { download, extract });

    expect(await readFile(paths.encoder, 'utf8')).toBe('encoder.int8.onnx');
    expect(await readFile(paths.vad, 'utf8')).toBe('vad model');
    expect(download).toHaveBeenCalledTimes(2);
    expect(extract).toHaveBeenCalledOnce();
  });

  it('downloads a file only when its content matches the supplied SHA-256', async () => {
    const cacheDir = await makeCache();
    const destination = join(cacheDir, 'model');
    const content = 'verified bytes';
    const sha256 = createHash('sha256').update(content).digest('hex');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(content)),
    );

    await downloadVerifiedModel('https://models.example/model', destination, sha256);

    expect(await readFile(destination, 'utf8')).toBe(content);
  });

  it('rejects unsuccessful and bodyless model responses', async () => {
    const cacheDir = await makeCache();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
        .mockResolvedValueOnce(new Response(null)),
    );

    await expect(
      downloadVerifiedModel('https://models.example/model', join(cacheDir, 'failed'), 'unused'),
    ).rejects.toThrow('Speech model download failed');
    await expect(
      downloadVerifiedModel('https://models.example/model', join(cacheDir, 'empty'), 'unused'),
    ).rejects.toThrow('Speech model download failed');
  });

  it('cleans up after the default archive extractor rejects an invalid archive', async () => {
    const cacheDir = await makeCache();
    const download = vi.fn(async (_url: string, destination: string) => {
      await writeFile(destination, 'not a tar archive');
    });

    await expect(ensureParakeetModels(cacheDir, { download })).rejects.toThrow();
    expect(await import('node:fs/promises').then(({ readdir }) => readdir(cacheDir))).toEqual([]);
  });

  it('rejects incomplete extracted model archives and removes their staging data', async () => {
    const cacheDir = await makeCache();
    const download = vi.fn(async (_url: string, destination: string) => {
      await writeFile(destination, 'archive');
    });
    const extract = vi.fn(async () => undefined);

    await expect(ensureParakeetModels(cacheDir, { download, extract })).rejects.toThrow(
      'Speech model archive is incomplete',
    );
    expect(await import('node:fs/promises').then(({ readdir }) => readdir(cacheDir))).toEqual([]);
  });

  it('removes the temporary VAD file when its download fails', async () => {
    const cacheDir = await makeCache();
    const modelDir = join(cacheDir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
    await mkdir(modelDir);
    await Promise.all(
      ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].map((file) =>
        writeFile(join(modelDir, file), file),
      ),
    );
    const download = vi.fn(async () => {
      throw new Error('VAD download failed');
    });

    await expect(ensureParakeetModels(cacheDir, { download })).rejects.toThrow(
      'VAD download failed',
    );
    expect(await import('node:fs/promises').then(({ readdir }) => readdir(cacheDir))).toEqual([
      'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    ]);
  });
});
