import { describe, expect, it, vi } from 'vitest';

import { createParakeetSegmenter, type ParakeetVad } from './parakeet-segmenter';

// Builds a fake Silero detector for deterministic segmenter tests.
function makeVad(states: boolean[]) {
  let detected = false;
  const segments: Float32Array[] = [];
  const vad: ParakeetVad = {
    acceptWaveform: vi.fn(() => {
      detected = states.shift() ?? false;
      if (!detected && segments.length === 0) segments.push(new Float32Array([2, 3]));
    }),
    isDetected: () => detected,
    isEmpty: () => segments.length === 0,
    front: () => ({ samples: segments[0] ?? new Float32Array(), start: 0 }),
    pop: () => {
      segments.shift();
    },
    flush: vi.fn(() => {
      const wasDetected = detected;
      detected = false;
      if (wasDetected && segments.length === 0) segments.push(new Float32Array([2, 3]));
    }),
  };
  return vad;
}

// Builds a simple circular buffer fake with sherpa-onnx-compatible methods.
function makeBuffer() {
  let values: number[] = [];
  return {
    push: (samples: Float32Array) => {
      values.push(...samples);
    },
    size: () => values.length,
    head: () => 0,
    get: (start: number, length: number) => Float32Array.from(values.slice(start, start + length)),
    pop: (length: number) => {
      values = values.slice(length);
    },
  };
}

describe('createParakeetSegmenter', () => {
  it('returns closed voice segments and the current open audio', () => {
    const vad = makeVad([true, false]);
    const segmenter = createParakeetSegmenter(vad, makeBuffer(), 2);

    const first = segmenter.push(new Float32Array([0.1, 0.2]));
    expect(first.finals).toEqual([]);
    expect(first.open).toEqual(new Float32Array([0.1, 0.2]));

    const second = segmenter.push(new Float32Array([0.3, 0.4]));
    expect(second.finals).toEqual([new Float32Array([2, 3])]);
    expect(second.open).toEqual(new Float32Array());
  });

  it('flushes and returns the final open VAD segment', () => {
    const vad = makeVad([true]);
    const segmenter = createParakeetSegmenter(vad, makeBuffer(), 2);
    segmenter.push(new Float32Array([0.1, 0.2]));

    expect(segmenter.flush().finals).toEqual([new Float32Array([2, 3])]);
    expect(vad.flush).toHaveBeenCalledOnce();
  });

  it('flushes an empty segmenter without inventing a speech segment', () => {
    const vad = makeVad([]);
    const segmenter = createParakeetSegmenter(vad, makeBuffer(), 2);

    expect(segmenter.flush()).toEqual({ finals: [], open: new Float32Array() });
  });

  it('passes a partial audio window to VAD when flushing', () => {
    const vad = makeVad([true]);
    const segmenter = createParakeetSegmenter(vad, makeBuffer(), 4);
    segmenter.push(new Float32Array([0.1, 0.2]));

    expect(segmenter.flush().finals).toEqual([new Float32Array([2, 3])]);
    expect(vad.acceptWaveform).toHaveBeenCalledWith(new Float32Array([0.1, 0.2, 0, 0]));
  });

  it('handles leading silence before a speech segment opens', () => {
    const vad = makeVad([false]);
    const segmenter = createParakeetSegmenter(vad, makeBuffer(), 2);

    expect(segmenter.push(new Float32Array([0.1, 0.2])).finals).toEqual([new Float32Array([2, 3])]);
  });
});
