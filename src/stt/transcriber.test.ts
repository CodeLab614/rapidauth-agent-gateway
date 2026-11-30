import { describe, expect, it, vi } from 'vitest';

import { createLazyTranscriber, type TranscribeFn } from './transcriber';

/** Builds a transcription result for tests. */
const result = (text: string) => ({ text, language: 'en' as const });

const samples = new Float32Array([0, 0.1]);

describe('createLazyTranscriber', () => {
  it('does not load until first use and loads only once', async () => {
    const run: TranscribeFn = vi.fn(async () => result('text'));
    const load = vi.fn(async () => run);
    const transcriber = createLazyTranscriber(load);

    expect(load).not.toHaveBeenCalled();
    expect(await transcriber.transcribe(samples, 'en')).toEqual(result('text'));
    expect(await transcriber.transcribe(samples)).toEqual(result('text'));
    expect(load).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenNthCalledWith(1, samples, 'en');
    expect(run).toHaveBeenNthCalledWith(2, samples, undefined);
  });

  it('resets after a failed load so a later request retries', async () => {
    const load = vi
      .fn<() => Promise<TranscribeFn>>()
      .mockRejectedValueOnce(new Error('download failed'))
      .mockResolvedValueOnce(async () => result('recovered'));
    const transcriber = createLazyTranscriber(load);

    await expect(transcriber.transcribe(samples)).rejects.toThrow('download failed');
    expect(await transcriber.transcribe(samples)).toEqual(result('recovered'));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('runs inference serially', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const run: TranscribeFn = vi
      .fn<TranscribeFn>()
      .mockImplementationOnce(async () => {
        order.push('start-1');
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        order.push('end-1');
        return result('one');
      })
      .mockImplementationOnce(async () => {
        order.push('start-2');
        return result('two');
      });
    const transcriber = createLazyTranscriber(async () => run);

    const first = transcriber.transcribe(samples);
    const second = transcriber.transcribe(samples);
    await vi.waitFor(() => expect(order).toEqual(['start-1']));
    release();

    expect(await Promise.all([first, second])).toEqual([result('one'), result('two')]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2']);
  });

  it('continues the queue after an inference failure', async () => {
    const run: TranscribeFn = vi
      .fn<TranscribeFn>()
      .mockRejectedValueOnce(new Error('inference failed'))
      .mockResolvedValueOnce(result('fine'));
    const transcriber = createLazyTranscriber(async () => run);

    await expect(transcriber.transcribe(samples)).rejects.toThrow('inference failed');
    expect(await transcriber.transcribe(samples)).toEqual(result('fine'));
  });

  it('warms the model up without running inference', async () => {
    const run: TranscribeFn = vi.fn(async () => result('x'));
    const load = vi.fn(async () => run);
    const transcriber = createLazyTranscriber(load);

    await transcriber.warmup();
    expect(load).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });
});
