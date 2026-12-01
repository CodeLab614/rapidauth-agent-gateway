import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

import type { ParakeetEngine } from './parakeet-engine';
import type { ParakeetSegmenter } from './parakeet-segmenter';
import { MAX_AUDIO_SECONDS, STT_SAMPLE_RATE } from './pcm';
import type { DictationTelemetryObservation, TelemetryService } from '../telemetry/telemetry';

// Fixed live-dictation limits from the gateway contract.
export const DICTATION_CHUNK_MAX_SECONDS = 2;
const SESSION_IDLE_MS = 30000;
const PARTIAL_GROWTH_SAMPLES = STT_SAMPLE_RATE * 0.4;
const MAX_CHUNK_SAMPLES = STT_SAMPLE_RATE * DICTATION_CHUNK_MAX_SECONDS;

// Dependencies that make live sessions deterministic in unit tests.
export interface DictationSessionsOptions {
  engine: Pick<ParakeetEngine, 'createSegmenter' | 'transcribeSegment'>;
  maxSessions: number;
  now?: () => number;
  telemetry?: Pick<TelemetryService, 'beginDictation'>;
  monotonicNow?: () => number;
}

// Session creation result used by the HTTP router.
export type DictationCreateResult =
  { ok: true; sessionId: string } | { ok: false; reason: 'unavailable' };

// Chunk request outcome used by the HTTP router.
export type DictationChunkResult =
  | { ok: true; seq: number; partial: string; finals: string[] }
  | { ok: false; reason: 'invalid' | 'not-found' | 'too-long' };

// Finish request outcome used by the HTTP router.
export type DictationFinishResult =
  { ok: true; finals: string[]; text: string } | { ok: false; reason: 'not-found' };

// One in-memory dictation session; no timer is required to expire idle sessions.
interface DictationSession {
  subjectDigest: Buffer;
  segmenter: ParakeetSegmenter;
  nextSeq: number;
  totalSamples: number;
  lastActivity: number;
  lastPartialSamples: number;
  partial: string;
  finals: string[];
  queue: Promise<void>;
  telemetry?: DictationTelemetryObservation;
  partialLatencyTotalMs: number;
  partialLatencyCount: number;
  partialLatencyMaxMs: number;
}

// Compares subject digests with a fixed-length constant-time operation.
function matchesSubject(session: DictationSession, subject: string): boolean {
  const digest = createHash('sha256').update(subject).digest();
  return timingSafeEqual(session.subjectDigest, digest);
}

// Tracks active live sessions and serializes every operation within a session.
export interface DictationSessions {
  create(subject: string): Promise<DictationCreateResult>;
  chunk(
    sessionId: string,
    subject: string,
    seq: number,
    samples: Float32Array,
  ): Promise<DictationChunkResult>;
  finish(sessionId: string, subject: string): Promise<DictationFinishResult>;
  cancel(sessionId: string, subject: string): Promise<{ ok: true }>;
}

/**
 * Creates an in-memory session manager backed by the process-wide Parakeet
 * decoder queue. Idle sessions are removed lazily when an operation arrives.
 */
export function createDictationSessions(options: DictationSessionsOptions): DictationSessions {
  const now = options.now ?? Date.now;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const sessions = new Map<string, DictationSession>();
  let pendingSessions = 0;

  // Starts a trace without allowing a telemetry fault to reject dictation.
  const startTelemetry = (sessionId: string, subjectDigest: Buffer) => {
    try {
      return options.telemetry?.beginDictation(sessionId, subjectDigest.toString('hex'));
    } catch {
      return undefined;
    }
  };

  const expireIdleSessions = (): void => {
    const cutoff = now() - SESSION_IDLE_MS;
    for (const [sessionId, session] of sessions) {
      if (session.lastActivity < cutoff) {
        sessions.delete(sessionId);
        finishTelemetry(session, 'expired');
      }
    }
  };

  const enqueue = <T>(session: DictationSession, operation: () => Promise<T>): Promise<T> => {
    const result = session.queue.then(operation);
    session.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const getSession = (sessionId: string, subject: string): DictationSession | undefined => {
    expireIdleSessions();
    const session = sessions.get(sessionId);
    if (session === undefined || !matchesSubject(session, subject)) return undefined;
    return session;
  };

  const transcribeFinals = async (
    session: DictationSession,
    samples: Float32Array[],
  ): Promise<string[]> => {
    const finals: string[] = [];
    for (const segment of samples) {
      const result = await options.engine.transcribeSegment(segment);
      const text = result.text.trim();
      if (text !== '') {
        finals.push(text);
        session.finals.push(text);
      }
    }
    return finals;
  };

  // Ends session telemetry with content-free metrics and optional transcript text.
  const finishTelemetry = (
    session: DictationSession,
    result: 'finished' | 'cancelled' | 'expired',
    text?: string,
  ): void => {
    try {
      session.telemetry?.finish({
        audioDurationSeconds: session.totalSamples / STT_SAMPLE_RATE,
        chunkCount: session.nextSeq,
        partialLatencyAverageMs:
          session.partialLatencyCount === 0
            ? 0
            : session.partialLatencyTotalMs / session.partialLatencyCount,
        partialLatencyMaxMs: session.partialLatencyMaxMs,
        phraseCount: session.finals.length,
        result,
        ...(text !== undefined ? { text } : {}),
      });
    } catch {
      // Telemetry failures never alter a dictation response.
    }
  };

  return {
    async create(subject) {
      expireIdleSessions();
      if (sessions.size + pendingSessions >= options.maxSessions) {
        return { ok: false, reason: 'unavailable' };
      }
      pendingSessions += 1;
      try {
        const segmenter = await options.engine.createSegmenter();
        const sessionId = randomUUID();
        const subjectDigest = createHash('sha256').update(subject).digest();
        sessions.set(sessionId, {
          subjectDigest,
          segmenter,
          nextSeq: 0,
          totalSamples: 0,
          lastActivity: now(),
          lastPartialSamples: 0,
          partial: '',
          finals: [],
          queue: Promise.resolve(),
          telemetry: startTelemetry(sessionId, subjectDigest),
          partialLatencyTotalMs: 0,
          partialLatencyCount: 0,
          partialLatencyMaxMs: 0,
        });
        return { ok: true, sessionId };
      } catch {
        return { ok: false, reason: 'unavailable' };
      } finally {
        pendingSessions -= 1;
      }
    },
    async chunk(sessionId, subject, seq, samples) {
      const session = getSession(sessionId, subject);
      if (session === undefined) return { ok: false, reason: 'not-found' };
      if (samples.length === 0 || samples.length > MAX_CHUNK_SAMPLES) {
        return { ok: false, reason: 'invalid' };
      }
      return enqueue(session, async () => {
        if (sessions.get(sessionId) !== session) return { ok: false, reason: 'not-found' };
        if (seq !== session.nextSeq) return { ok: false, reason: 'invalid' };
        if (session.totalSamples + samples.length > MAX_AUDIO_SECONDS * STT_SAMPLE_RATE) {
          return { ok: false, reason: 'too-long' };
        }
        session.nextSeq += 1;
        session.totalSamples += samples.length;
        session.lastActivity = now();
        const update = session.segmenter.push(samples);
        const finals = await transcribeFinals(session, update.finals);
        if (update.finals.length > 0) {
          session.partial = '';
          session.lastPartialSamples = 0;
        }
        if (update.open.length === 0) {
          session.partial = '';
          session.lastPartialSamples = 0;
        } else if (update.open.length - session.lastPartialSamples >= PARTIAL_GROWTH_SAMPLES) {
          const startedAt = monotonicNow();
          const result = await options.engine.transcribeSegment(update.open);
          const latencyMs = Math.round(Math.max(0, monotonicNow() - startedAt));
          session.partialLatencyTotalMs += latencyMs;
          session.partialLatencyCount += 1;
          session.partialLatencyMaxMs = Math.max(session.partialLatencyMaxMs, latencyMs);
          session.partial = result.text.trim();
          session.lastPartialSamples = update.open.length;
          try {
            session.telemetry?.partial(latencyMs);
          } catch {
            // Telemetry failures never affect a dictation response.
          }
        }
        return { ok: true, seq, partial: session.partial, finals };
      });
    },
    async finish(sessionId, subject) {
      const session = getSession(sessionId, subject);
      if (session === undefined) return { ok: false, reason: 'not-found' };
      return enqueue(session, async () => {
        if (sessions.get(sessionId) !== session) return { ok: false, reason: 'not-found' };
        const update = session.segmenter.flush();
        const finals = await transcribeFinals(session, update.finals);
        if (update.open.length > 0) {
          const result = await options.engine.transcribeSegment(update.open);
          const text = result.text.trim();
          if (text !== '') {
            finals.push(text);
            session.finals.push(text);
          }
        }
        sessions.delete(sessionId);
        finishTelemetry(session, 'finished', session.finals.join(' '));
        return { ok: true, finals, text: session.finals.join(' ') };
      });
    },
    async cancel(sessionId, subject) {
      const session = getSession(sessionId, subject);
      if (session === undefined) return { ok: true };
      await enqueue(session, async () => {
        sessions.delete(sessionId);
        finishTelemetry(session, 'cancelled');
      });
      return { ok: true };
    },
  };
}
