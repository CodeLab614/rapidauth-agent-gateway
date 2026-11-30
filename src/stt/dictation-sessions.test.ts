import { describe, expect, it, vi } from 'vitest';

import type { ParakeetSegmenter } from './parakeet-segmenter';
import type { ParakeetEngine } from './parakeet-engine';
import { createDictationSessions } from './dictation-sessions';

function createEngine() {
  const segmenters: Array<{
    push: ReturnType<typeof vi.fn>;
    flush: ReturnType<typeof vi.fn>;
  }> = [];
  const engine = {
    transcriber: { transcribe: vi.fn(), warmup: vi.fn() },
    warmup: vi.fn(async () => undefined),
    createSegmenter: vi.fn(async () => {
      const segmenter = {
        push: vi.fn(() => ({ finals: [], open: new Float32Array() })),
        flush: vi.fn(() => ({ finals: [], open: new Float32Array() })),
      };
      segmenters.push(segmenter);
      return segmenter as unknown as ParakeetSegmenter;
    }),
    transcribeSegment: vi.fn(async (samples: Float32Array) => ({ text: `${samples.length}` })),
  } satisfies ParakeetEngine;
  return { engine, getSegmenters: () => segmenters };
}

describe('dictation session manager', () => {
  it('serializes chunks, checks consecutive sequence numbers and returns cached partials under 0.4 seconds', async () => {
    const { engine, getSegmenters } = createEngine();
    const sessions = createDictationSessions({ engine, maxSessions: 2, now: () => 0 });
    const created = await sessions.create('user-1');
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const segmenter = getSegmenters()[0]!;
    segmenter.push.mockReturnValueOnce({ finals: [], open: new Float32Array(6400) });
    segmenter.push.mockReturnValueOnce({ finals: [], open: new Float32Array(12000) });
    const first = await sessions.chunk(created.sessionId, 'user-1', 0, new Float32Array(1));
    expect(first).toMatchObject({ ok: true, seq: 0, partial: '6400', finals: [] });
    const outOfOrder = await sessions.chunk(created.sessionId, 'user-1', 2, new Float32Array(1));
    expect(outOfOrder).toEqual({ ok: false, reason: 'invalid' });
    const second = await sessions.chunk(created.sessionId, 'user-1', 1, new Float32Array(1));
    expect(second).toMatchObject({ ok: true, seq: 1, partial: '6400', finals: [] });
    expect(engine.transcribeSegment).toHaveBeenCalledTimes(1);
  });

  it('closes final phrases on finish and joins all session text', async () => {
    const { engine, getSegmenters } = createEngine();
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    getSegmenters()[0]!.push.mockReturnValue({
      finals: [new Float32Array(7)],
      open: new Float32Array(),
    });
    const chunk = await sessions.chunk(created.sessionId, 'user', 0, new Float32Array(5));
    expect(chunk).toMatchObject({ ok: true, finals: ['7'] });
    getSegmenters()[0]!.flush.mockReturnValue({
      finals: [new Float32Array(9)],
      open: new Float32Array(1),
    });
    const result = await sessions.finish(created.sessionId, 'user');
    expect(result).toEqual({ ok: true, finals: ['9', '1'], text: '7 9 1' });
  });

  it('finishes a session without attempting to transcribe an empty open segment', async () => {
    const { engine } = createEngine();
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');

    await expect(sessions.finish(created.sessionId, 'user')).resolves.toEqual({
      ok: true,
      finals: [],
      text: '',
    });
    expect(engine.transcribeSegment).not.toHaveBeenCalled();
  });

  it('expires idle sessions, hides subject mismatches and enforces capacity and audio length', async () => {
    const { engine } = createEngine();
    let now = 0;
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => now });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    expect(await sessions.chunk(created.sessionId, 'other', 0, new Float32Array(1))).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await sessions.create('another')).toEqual({ ok: false, reason: 'unavailable' });
    expect(await sessions.chunk(created.sessionId, 'user', 0, new Float32Array(32001))).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(await sessions.chunk(created.sessionId, 'user', 0, new Float32Array())).toEqual({
      ok: false,
      reason: 'invalid',
    });
    for (let seq = 0; seq < 60; seq += 1) {
      expect(
        await sessions.chunk(created.sessionId, 'user', seq, new Float32Array(32000)),
      ).toMatchObject({ ok: true });
    }
    expect(await sessions.chunk(created.sessionId, 'user', 60, new Float32Array(16000))).toEqual({
      ok: false,
      reason: 'too-long',
    });
    now = 30001;
    expect(await sessions.finish(created.sessionId, 'user')).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it('cancels without decoding and accepts a replacement session', async () => {
    const { engine } = createEngine();
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    expect(await sessions.cancel(created.sessionId, 'user')).toEqual({ ok: true });
    expect(engine.transcribeSegment).not.toHaveBeenCalled();
    expect((await sessions.create('next')).ok).toBe(true);
  });

  it('reserves capacity while the segmenter is loading', async () => {
    const { engine } = createEngine();
    let release: ((segmenter: ParakeetSegmenter) => void) | undefined;
    engine.createSegmenter.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const creating = sessions.create('first');
    await Promise.resolve();
    expect(await sessions.create('second')).toEqual({ ok: false, reason: 'unavailable' });
    release?.({
      push: () => ({ finals: [], open: new Float32Array() }),
      flush: () => ({ finals: [], open: new Float32Array() }),
    });
    expect(await creating).toMatchObject({ ok: true });
  });

  it('handles model-load failures and empty utterances without retaining blank finals', async () => {
    const { engine, getSegmenters } = createEngine();
    engine.createSegmenter.mockRejectedValueOnce(new Error('native model unavailable'));
    const sessions = createDictationSessions({ engine, maxSessions: 2, now: () => 0 });
    expect(await sessions.create('failed')).toEqual({ ok: false, reason: 'unavailable' });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    engine.transcribeSegment.mockResolvedValue({ text: '   ' });
    getSegmenters()[0]!.push.mockReturnValue({
      finals: [new Float32Array(5)],
      open: new Float32Array(),
    });
    expect(await sessions.chunk(created.sessionId, 'user', 0, new Float32Array(1))).toEqual({
      ok: true,
      seq: 0,
      partial: '',
      finals: [],
    });
    getSegmenters()[0]!.flush.mockReturnValue({ finals: [], open: new Float32Array(1) });
    expect(await sessions.finish(created.sessionId, 'user')).toEqual({
      ok: true,
      finals: [],
      text: '',
    });
    expect(await sessions.finish(created.sessionId, 'user')).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await sessions.cancel('missing', 'user')).toEqual({ ok: true });
  });

  it('keeps a session queue usable after a decoder rejects', async () => {
    const { engine, getSegmenters } = createEngine();
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    engine.transcribeSegment.mockRejectedValueOnce(new Error('decoder failed'));
    getSegmenters()[0]!.push.mockReturnValueOnce({
      finals: [new Float32Array(1)],
      open: new Float32Array(),
    });
    await expect(sessions.chunk(created.sessionId, 'user', 0, new Float32Array(1))).rejects.toThrow(
      'decoder failed',
    );
    expect(await sessions.chunk(created.sessionId, 'user', 1, new Float32Array(1))).toMatchObject({
      ok: true,
      seq: 1,
    });
  });

  it('does not process work queued after cancellation', async () => {
    const { engine, getSegmenters } = createEngine();
    let releaseDecode: (() => void) | undefined;
    engine.transcribeSegment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseDecode = () => resolve({ text: 'spoken' });
        }),
    );
    const sessions = createDictationSessions({ engine, maxSessions: 1, now: () => 0 });
    const created = await sessions.create('user');
    if (!created.ok) throw new Error('expected creation');
    getSegmenters()[0]!.push.mockReturnValue({
      finals: [new Float32Array(1)],
      open: new Float32Array(),
    });
    const firstChunk = sessions.chunk(created.sessionId, 'user', 0, new Float32Array(1));
    await vi.waitFor(() => expect(engine.transcribeSegment).toHaveBeenCalled());
    const cancellation = sessions.cancel(created.sessionId, 'user');
    const queuedChunk = sessions.chunk(created.sessionId, 'user', 1, new Float32Array(1));
    const queuedFinish = sessions.finish(created.sessionId, 'user');
    releaseDecode?.();
    await firstChunk;
    await cancellation;
    expect(await queuedChunk).toEqual({ ok: false, reason: 'not-found' });
    expect(await queuedFinish).toEqual({ ok: false, reason: 'not-found' });
  });
});
