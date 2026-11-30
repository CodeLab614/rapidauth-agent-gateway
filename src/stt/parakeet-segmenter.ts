// One speech segment emitted by sherpa-onnx's VAD.
export interface ParakeetSpeechSegment {
  samples: Float32Array;
  start: number;
}

// Minimal sherpa-onnx VAD API used by the live segmenter.
export interface ParakeetVad {
  acceptWaveform(samples: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  front(): ParakeetSpeechSegment;
  pop(): void;
  flush(): void;
}

// Minimal sherpa-onnx circular buffer API used to build VAD windows.
export interface ParakeetCircularBuffer {
  push(samples: Float32Array): void;
  size(): number;
  head(): number;
  get(start: number, count: number): Float32Array;
  pop(count: number): void;
}

// Results from one chunk or the final flush operation.
export interface ParakeetSegmentUpdate {
  finals: Float32Array[];
  open: Float32Array;
}

// Streaming segmenter interface consumed by dictation sessions.
export interface ParakeetSegmenter {
  push(samples: Float32Array): ParakeetSegmentUpdate;
  flush(): ParakeetSegmentUpdate;
}

// Concatenates immutable chunks into one sample array.
function joinSamples(chunks: Float32Array[]): Float32Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const joined = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

/**
 * Creates a Silero VAD segmenter that accepts audio chunks and exposes closed
 * voice segments alongside the audio for the still-open segment.
 */
export function createParakeetSegmenter(
  vad: ParakeetVad,
  buffer: ParakeetCircularBuffer,
  windowSize = 512,
): ParakeetSegmenter {
  let openChunks: Float32Array[] = [];

  const drain = (): Float32Array[] => {
    const finals: Float32Array[] = [];
    while (!vad.isEmpty()) {
      finals.push(vad.front().samples);
      vad.pop();
    }
    return finals;
  };

  return {
    push(samples) {
      const finals: Float32Array[] = [];
      buffer.push(samples);
      while (buffer.size() >= windowSize) {
        const window = buffer.get(buffer.head(), windowSize);
        buffer.pop(windowSize);
        vad.acceptWaveform(window);
        if (vad.isDetected()) openChunks.push(window);
        else if (openChunks.length > 0) openChunks.push(window);
        const closed = drain();
        if (closed.length > 0) {
          finals.push(...closed);
          openChunks = [];
        }
      }
      const pending =
        buffer.size() > 0 ? buffer.get(buffer.head(), buffer.size()) : new Float32Array();
      return {
        finals,
        open: joinSamples([...openChunks, ...(openChunks.length > 0 ? [pending] : [])]),
      };
    },
    flush() {
      if (buffer.size() > 0) {
        const pending = buffer.get(buffer.head(), buffer.size());
        const padded = new Float32Array(windowSize);
        padded.set(pending);
        vad.acceptWaveform(padded);
      }
      vad.flush();
      const finals = drain();
      if (finals.length > 0) openChunks = [];
      return { finals, open: joinSamples(openChunks) };
    },
  };
}
