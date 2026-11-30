import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  transcribe: vi.fn(),
  generateText: vi.fn(),
  openaiTranscription: vi.fn((id: string) => ({ kind: 'openai-transcription', id })),
  createOpenAI: vi.fn(),
  googleModel: vi.fn((id: string) => ({ kind: 'google', id })),
  createGoogle: vi.fn(),
  openrouterChat: vi.fn((id: string) => ({ kind: 'openrouter', id })),
  createOpenRouter: vi.fn(),
}));

vi.mock('ai', () => ({ transcribe: mocks.transcribe, generateText: mocks.generateText }));
vi.mock('@ai-sdk/openai', () => ({ createOpenAI: mocks.createOpenAI }));
vi.mock('@ai-sdk/google', () => ({ createGoogleGenerativeAI: mocks.createGoogle }));
vi.mock('@openrouter/ai-sdk-provider', () => ({ createOpenRouter: mocks.createOpenRouter }));

import { cloudTranscribe, type CloudTranscribeParams } from './cloud-transcribe';

const wav = new Uint8Array([1, 2, 3]);
const defaults = { openaiModel: 'gpt-4o-mini-transcribe', googleModel: 'gemini-2.5-flash' };

/** Builds request parameters, overriding the given fields. */
function params(overrides: Partial<CloudTranscribeParams>): CloudTranscribeParams {
  return { provider: 'openai', apiKey: 'sk-test', wav, defaults, ...overrides };
}

describe('cloudTranscribe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createOpenAI.mockReturnValue({ transcription: mocks.openaiTranscription });
    mocks.createGoogle.mockReturnValue(mocks.googleModel);
    mocks.createOpenRouter.mockReturnValue({ chat: mocks.openrouterChat });
    mocks.transcribe.mockResolvedValue({ text: 'from openai' });
    mocks.generateText.mockResolvedValue({ text: 'from llm' });
  });

  it('transcribes with the OpenAI transcription model and ignores the chat model', async () => {
    const text = await cloudTranscribe(params({ model: 'gpt-5' }));

    expect(text).toBe('from openai');
    expect(mocks.createOpenAI).toHaveBeenCalledWith({ apiKey: 'sk-test' });
    expect(mocks.openaiTranscription).toHaveBeenCalledWith('gpt-4o-mini-transcribe');
    const call = mocks.transcribe.mock.calls[0]?.[0];
    expect(call.audio).toBe(wav);
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    expect(call).not.toHaveProperty('providerOptions');
  });

  it('passes the language hint to OpenAI only when given', async () => {
    await cloudTranscribe(params({ language: 'es' }));

    expect(mocks.transcribe.mock.calls[0]?.[0].providerOptions).toEqual({
      openai: { language: 'es' },
    });
  });

  it('uses the requested Gemini model, with a WAV file part and instruction', async () => {
    const text = await cloudTranscribe(
      params({ provider: 'google', model: 'gemini-2.5-pro', language: 'en' }),
    );

    expect(text).toBe('from llm');
    expect(mocks.createGoogle).toHaveBeenCalledWith({ apiKey: 'sk-test' });
    expect(mocks.googleModel).toHaveBeenCalledWith('gemini-2.5-pro');
    const call = mocks.generateText.mock.calls[0]?.[0];
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
    const content = call.messages[0].content;
    expect(content[0].text).toContain('verbatim');
    expect(content[0].text).toContain('language is en');
    expect(content[1]).toEqual({ type: 'file', mediaType: 'audio/wav', data: wav });
  });

  it('falls back to the default Gemini model when the model is not a Gemini one', async () => {
    await cloudTranscribe(params({ provider: 'google', model: 'gpt-5' }));
    await cloudTranscribe(params({ provider: 'google' }));

    expect(mocks.googleModel).toHaveBeenNthCalledWith(1, 'gemini-2.5-flash');
    expect(mocks.googleModel).toHaveBeenNthCalledWith(2, 'gemini-2.5-flash');
    expect(mocks.generateText.mock.calls[1]?.[0].messages[0].content[0].text).not.toContain(
      'language is',
    );
  });

  it('uses the requested model with OpenRouter', async () => {
    const text = await cloudTranscribe(
      params({ provider: 'openrouter', model: 'google/gemini-x' }),
    );

    expect(text).toBe('from llm');
    expect(mocks.createOpenRouter).toHaveBeenCalledWith({ apiKey: 'sk-test' });
    expect(mocks.openrouterChat).toHaveBeenCalledWith('google/gemini-x');
  });

  it('returns null for OpenRouter without a model', async () => {
    expect(await cloudTranscribe(params({ provider: 'openrouter' }))).toBeNull();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it('propagates provider failures', async () => {
    mocks.transcribe.mockRejectedValue(new Error('bad key'));

    await expect(cloudTranscribe(params({}))).rejects.toThrow('bad key');
  });
});
