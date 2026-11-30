import { describe, expect, it, vi } from 'vitest';

vi.mock('@huggingface/transformers', () => ({
  Tensor: class {
    constructor(
      public type: string,
      public data: BigInt64Array,
      public dims: number[],
    ) {}
  },
}));

import { detectLanguage, type DetectionModel, type DetectionProcessor } from './detect-language';

/** Builds a fake model whose logits give each language token the supplied score. */
function fakeModel(en: number, es: number): DetectionModel {
  const data = new Float32Array(10);
  data[3] = en;
  data[4] = es;
  return {
    generation_config: { decoder_start_token_id: 1, lang_to_id: { '<|en|>': 3, '<|es|>': 4 } },
    forward: vi.fn(async () => ({ logits: { data } })),
  };
}

describe('detectLanguage', () => {
  it('picks Spanish when its token has the higher logit', async () => {
    const processor = vi.fn<DetectionProcessor>(async () => ({ input_features: 'features' }));
    const model = fakeModel(1, 5);
    const samples = new Float32Array(30 * 16000 + 100);

    expect(await detectLanguage(processor, model, samples)).toBe('es');
    expect(vi.mocked(processor).mock.calls[0]?.[0]).toHaveLength(30 * 16000);
    const call = vi.mocked(model.forward).mock.calls[0]?.[0] as {
      input_features: string;
      decoder_input_ids: { type: string; data: BigInt64Array; dims: number[] };
    };
    expect(call.input_features).toBe('features');
    expect(call.decoder_input_ids.type).toBe('int64');
    expect(Array.from(call.decoder_input_ids.data)).toEqual([1n]);
    expect(call.decoder_input_ids.dims).toEqual([1, 1]);
  });

  it('picks English when its token has the higher logit', async () => {
    const processor = vi.fn(async () => ({ input_features: 'f' }));

    expect(await detectLanguage(processor, fakeModel(7, 2), new Float32Array(10))).toBe('en');
  });
});
