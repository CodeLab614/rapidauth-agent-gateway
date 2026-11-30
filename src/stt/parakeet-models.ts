import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

// Parakeet v3 int8 model release archive URL.
export const PARAKEET_MODEL_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2';

// SHA-256 digest of the Parakeet v3 int8 model release archive.
export const PARAKEET_MODEL_SHA256 =
  '1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9';

// Silero VAD model release URL.
export const SILERO_VAD_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx';

// SHA-256 digest of the Silero VAD model release file.
export const SILERO_VAD_SHA256 = '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6';

// Files required from the Parakeet model archive.
export interface ParakeetModelPaths {
  encoder: string;
  decoder: string;
  joiner: string;
  tokens: string;
  vad: string;
}

// Maps Node's callback-based execFile into a promise.
const execFileAsync = promisify(execFile);

// Checks whether a path is a regular file.
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Downloads a URL into a temporary path and checks its SHA-256 digest.
 */
export async function downloadVerifiedModel(
  url: string,
  destination: string,
  expectedSha256: string,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok || response.body === null) throw new Error('Speech model download failed');
  await pipeline(response.body, createWriteStream(destination, { flags: 'wx' }));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(destination)) hash.update(chunk);
  const digest = hash.digest('hex');
  if (digest !== expectedSha256) throw new Error('Speech model checksum mismatch');
}

// Injectable model cache operations used to keep installation tests offline.
export interface ParakeetModelCacheDependencies {
  download?: (url: string, destination: string, expectedSha256: string) => Promise<void>;
  extract?: (archivePath: string, stagingDir: string) => Promise<void>;
}

// Extracts a bzip2 tar archive with the system tar executable.
async function extractTarBz2(archivePath: string, stagingDir: string): Promise<void> {
  await execFileAsync('tar', ['-xjf', archivePath, '-C', stagingDir]);
}

// Resolves model paths within the configured cache directory.
function getModelPaths(cacheDir: string): ParakeetModelPaths {
  const modelDir = join(cacheDir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
  return {
    encoder: join(modelDir, 'encoder.int8.onnx'),
    decoder: join(modelDir, 'decoder.int8.onnx'),
    joiner: join(modelDir, 'joiner.int8.onnx'),
    tokens: join(modelDir, 'tokens.txt'),
    vad: join(cacheDir, 'silero_vad.onnx'),
  };
}

/**
 * Downloads and atomically installs Parakeet and Silero models in the cache.
 * Existing validated files are reused and failed installations can be retried.
 */
export async function ensureParakeetModels(
  cacheDir: string,
  dependencies: ParakeetModelCacheDependencies = {},
): Promise<ParakeetModelPaths> {
  const download = dependencies.download ?? downloadVerifiedModel;
  const extract = dependencies.extract ?? extractTarBz2;
  const paths = getModelPaths(cacheDir);
  await mkdir(cacheDir, { recursive: true });
  const allModelFiles = [paths.encoder, paths.decoder, paths.joiner, paths.tokens];
  if (!(await Promise.all(allModelFiles.map(isFile))).every(Boolean)) {
    const archivePath = join(cacheDir, `.parakeet-${randomUUID()}.part`);
    const stagingDir = await mkdtemp(join(cacheDir, '.parakeet-extract-'));
    const modelDir = join(cacheDir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
    try {
      await download(PARAKEET_MODEL_URL, archivePath, PARAKEET_MODEL_SHA256);
      await extract(archivePath, stagingDir);
      const stagedPaths = getModelPaths(stagingDir);
      if (
        !(
          await Promise.all(
            [stagedPaths.encoder, stagedPaths.decoder, stagedPaths.joiner, stagedPaths.tokens].map(
              isFile,
            ),
          )
        ).every(Boolean)
      ) {
        throw new Error('Speech model archive is incomplete');
      }
      await rm(modelDir, { recursive: true, force: true });
      await rename(join(stagingDir, 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'), modelDir);
    } finally {
      await rm(archivePath, { force: true });
      await rm(stagingDir, { recursive: true, force: true });
    }
  }
  if (!(await isFile(paths.vad))) {
    const temporaryVad = join(cacheDir, `.silero-${randomUUID()}.part`);
    try {
      await download(SILERO_VAD_URL, temporaryVad, SILERO_VAD_SHA256);
      await rename(temporaryVad, paths.vad);
    } finally {
      await rm(temporaryVad, { force: true });
    }
  }
  return paths;
}
