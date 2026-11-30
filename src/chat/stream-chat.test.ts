import { APICallError, type TextStreamPart, type ToolSet } from 'ai';
import { describe, expect, it, vi } from 'vitest';

import type { ChatSseEvent } from './contract';
import {
  classifyStreamError,
  createChatSseStream,
  formatSseEvent,
  normalizeFinishReason,
  streamChatEvents,
  type StreamTextFn,
} from './stream-chat';

const INVALID_KEY_ERROR = {
  code: 'INVALID_KEY',
  message: 'Provider rejected the API key',
} as const;

const PROVIDER_ERROR = {
  code: 'PROVIDER_UNAVAILABLE',
  message: 'Provider streaming failed',
} as const;

async function collectEvents(events: AsyncIterable<ChatSseEvent>): Promise<ChatSseEvent[]> {
  const collected: ChatSseEvent[] = [];
  for await (const event of events) {
    collected.push(event);
  }
  return collected;
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let output = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    output += decoder.decode(chunk.value, { stream: true });
  }
  return output + decoder.decode();
}

function makeApiCallError(overrides: {
  message?: string;
  statusCode?: number;
  responseBody?: string;
  data?: unknown;
}): APICallError {
  return new APICallError({
    message: overrides.message ?? 'Upstream API error',
    url: 'https://provider.example.test/v1/chat',
    requestBodyValues: {},
    statusCode: overrides.statusCode,
    responseBody: overrides.responseBody,
    data: overrides.data,
  });
}

function makeUsage(inputTokens: number | undefined, outputTokens: number | undefined) {
  return {
    inputTokens,
    inputTokenDetails: {
      noCacheTokens: inputTokens,
      cacheReadTokens: undefined,
      cacheWriteTokens: undefined,
    },
    outputTokens,
    outputTokenDetails: { textTokens: outputTokens, reasoningTokens: undefined },
    totalTokens:
      inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens + outputTokens
        : undefined,
  };
}

function mockStreamText(parts: readonly TextStreamPart<ToolSet>[]) {
  return vi.fn<StreamTextFn>().mockReturnValue({
    fullStream: (async function* () {
      for (const part of parts) {
        yield part;
      }
    })(),
  });
}

describe('stream-chat', () => {
  describe('formatSseEvent', () => {
    it('formats each gateway SSE event variant with standard SSE framing', () => {
      expect(formatSseEvent({ event: 'text-delta', data: { delta: 'Hello' } })).toBe(
        'event: text-delta\ndata: {"delta":"Hello"}\n\n',
      );
      expect(
        formatSseEvent({
          event: 'tool-call',
          data: { toolCallId: 'call_1', toolName: 'users.list', input: { limit: 5 } },
        }),
      ).toBe(
        'event: tool-call\ndata: {"toolCallId":"call_1","toolName":"users.list","input":{"limit":5}}\n\n',
      );
      expect(
        formatSseEvent({
          event: 'finish',
          data: { finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 20 } },
        }),
      ).toBe(
        'event: finish\ndata: {"finishReason":"stop","usage":{"inputTokens":10,"outputTokens":20}}\n\n',
      );
      expect(formatSseEvent({ event: 'error', data: INVALID_KEY_ERROR })).toBe(
        'event: error\ndata: {"code":"INVALID_KEY","message":"Provider rejected the API key"}\n\n',
      );
    });
  });

  describe('normalizeFinishReason', () => {
    it('preserves supported finish reasons and maps all others to other', () => {
      expect(normalizeFinishReason('stop')).toBe('stop');
      expect(normalizeFinishReason('tool-calls')).toBe('tool-calls');
      expect(normalizeFinishReason('length')).toBe('length');
      for (const other of [
        'content-filter',
        'error',
        'interrupted',
        'other',
        'custom',
        undefined,
      ]) {
        expect(normalizeFinishReason(other)).toBe('other');
      }
    });
  });

  describe('classifyStreamError', () => {
    it('classifies 401 and 403 APICallError instances as INVALID_KEY without leaking details', () => {
      const secret = 'sk-live-secret-do-not-leak';
      const r401 = classifyStreamError(
        makeApiCallError({ statusCode: 401, message: `Bad key ${secret}` }),
      );
      const r403 = classifyStreamError(
        makeApiCallError({ statusCode: 403, responseBody: `Denied ${secret}` }),
      );

      expect(r401).toEqual(INVALID_KEY_ERROR);
      expect(r403).toEqual(INVALID_KEY_ERROR);
      expect(JSON.stringify([r401, r403])).not.toContain(secret);
    });

    it('classifies Google 400 invalid key APICallError payloads as INVALID_KEY', () => {
      expect(
        classifyStreamError(
          makeApiCallError({
            statusCode: 400,
            responseBody: '{"error":{"details":[{"reason":"API_KEY_INVALID"}]}}',
          }),
        ),
      ).toEqual(INVALID_KEY_ERROR);
      expect(
        classifyStreamError(
          makeApiCallError({ statusCode: 400, message: 'API key not valid. Pass a valid key.' }),
        ),
      ).toEqual(INVALID_KEY_ERROR);
      expect(
        classifyStreamError(
          makeApiCallError({
            statusCode: 400,
            message: 'Bad Request',
            data: { error: { details: [{ reason: 'API_KEY_INVALID' }] } },
          }),
        ),
      ).toEqual(INVALID_KEY_ERROR);
    });

    it('classifies non-auth APICallError statuses and non-serializable data as PROVIDER_UNAVAILABLE', () => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;

      expect(
        classifyStreamError(
          makeApiCallError({ statusCode: 400, message: 'Invalid model ID', data: circular }),
        ),
      ).toEqual(PROVIDER_ERROR);
      expect(classifyStreamError(makeApiCallError({ statusCode: 500 }))).toEqual(PROVIDER_ERROR);
      expect(classifyStreamError(makeApiCallError({ message: 'No status code' }))).toEqual(
        PROVIDER_ERROR,
      );
    });

    it('classifies plain error records and arbitrary unknown values safely', () => {
      const secret = 'sk-plain-secret-value';

      expect(classifyStreamError({ statusCode: 401, message: secret })).toEqual(INVALID_KEY_ERROR);
      expect(
        classifyStreamError({ statusCode: 400, responseBody: '{"reason":"API_KEY_INVALID"}' }),
      ).toEqual(INVALID_KEY_ERROR);
      expect(
        classifyStreamError({ statusCode: 400, message: 'API key not valid for project' }),
      ).toEqual(INVALID_KEY_ERROR);
      expect(classifyStreamError({ statusCode: 503, message: secret })).toEqual(PROVIDER_ERROR);
      expect(classifyStreamError({ message: secret })).toEqual(PROVIDER_ERROR);

      const genericError = classifyStreamError(new Error(`boom ${secret}`));
      expect(genericError).toEqual(PROVIDER_ERROR);
      expect(JSON.stringify(genericError)).not.toContain(secret);
      expect(classifyStreamError('raw string error')).toEqual(PROVIDER_ERROR);
      expect(classifyStreamError(null)).toEqual(PROVIDER_ERROR);
    });
  });

  describe('streamChatEvents', () => {
    it('streams text deltas and finish usage while ignoring unrelated SDK parts', async () => {
      const controller = new AbortController();
      const streamTextFn = mockStreamText([
        { type: 'start' },
        { type: 'text-start', id: 'txt_1' },
        { type: 'text-delta', id: 'txt_1', text: 'Hello, ' },
        { type: 'reasoning-delta', id: 'rsn_1', text: 'internal thought' },
        { type: 'text-delta', id: 'txt_1', text: 'world!' },
        { type: 'text-end', id: 'txt_1' },
        { type: 'ping' },
        {
          type: 'finish',
          finishReason: 'stop',
          rawFinishReason: 'stop',
          totalUsage: makeUsage(15, 7),
        },
      ]);

      const events = await collectEvents(
        streamChatEvents(
          {
            provider: 'openai',
            apiKey: 'sk-openai-secret',
            model: 'gpt-4.1',
            system: 'Be concise.',
            messages: [{ role: 'user', content: 'Say hello' }],
            tools: [],
            abortSignal: controller.signal,
          },
          { streamTextFn },
        ),
      );

      expect(streamTextFn).toHaveBeenCalledTimes(1);
      const callOptions = streamTextFn.mock.calls[0]?.[0];
      expect(callOptions?.system).toBe('Be concise.');
      expect(callOptions?.messages).toEqual([{ role: 'user', content: 'Say hello' }]);
      expect(callOptions?.tools).toBeUndefined();
      expect(callOptions?.abortSignal).toBe(controller.signal);

      expect(events).toEqual([
        { event: 'text-delta', data: { delta: 'Hello, ' } },
        { event: 'text-delta', data: { delta: 'world!' } },
        {
          event: 'finish',
          data: { finishReason: 'stop', usage: { inputTokens: 15, outputTokens: 7 } },
        },
      ]);
    });

    it('passes SDK tools, emits tool-call events with normalized input, and defaults missing usage', async () => {
      const parts = [
        {
          type: 'tool-call',
          toolCallId: 'call_valid',
          toolName: 'users.list',
          input: { limit: 10 },
        },
        { type: 'tool-call', toolCallId: 'call_non_record', toolName: 'users.list', input: 'bad' },
        {
          type: 'finish',
          finishReason: 'tool-calls',
          rawFinishReason: 'tool_calls',
          totalUsage: makeUsage(undefined, undefined),
        },
      ] as unknown as Array<TextStreamPart<ToolSet>>;

      const streamTextFn = mockStreamText(parts);
      const events = await collectEvents(
        streamChatEvents(
          {
            provider: 'anthropic',
            apiKey: 'sk-ant-secret',
            model: 'claude-sonnet-4-6',
            messages: [{ role: 'user', content: 'List users' }],
            tools: [
              {
                name: 'users.list',
                description: 'Lists users',
                inputSchema: { type: 'object', properties: { limit: { type: 'integer' } } },
              },
            ],
          },
          { streamTextFn },
        ),
      );

      expect(Object.keys(streamTextFn.mock.calls[0]?.[0].tools ?? {})).toEqual(['users.list']);
      expect(events).toEqual([
        {
          event: 'tool-call',
          data: { toolCallId: 'call_valid', toolName: 'users.list', input: { limit: 10 } },
        },
        {
          event: 'tool-call',
          data: { toolCallId: 'call_non_record', toolName: 'users.list', input: {} },
        },
        {
          event: 'finish',
          data: { finishReason: 'tool-calls', usage: { inputTokens: 0, outputTokens: 0 } },
        },
      ]);
    });

    it('defaults usage to zeros when finish part omits totalUsage at runtime', async () => {
      const streamTextFn = mockStreamText([
        {
          type: 'finish',
          finishReason: 'length',
          rawFinishReason: 'length',
          totalUsage: undefined,
        },
      ] as unknown as Array<TextStreamPart<ToolSet>>);

      const events = await collectEvents(
        streamChatEvents(
          {
            provider: 'google',
            apiKey: 'AIza-secret',
            model: 'gemini-2.5-flash',
            messages: [{ role: 'user', content: 'Write a poem' }],
          },
          { streamTextFn },
        ),
      );

      expect(events).toEqual([
        {
          event: 'finish',
          data: { finishReason: 'length', usage: { inputTokens: 0, outputTokens: 0 } },
        },
      ]);
    });

    it('yields a classified error event and stops cleanly without emitting subsequent finish', async () => {
      const secret = 'sk-ant-invalid-secret';
      const streamTextFn = mockStreamText([
        { type: 'text-delta', id: 'txt_1', text: 'partial' },
        {
          type: 'error',
          error: makeApiCallError({ statusCode: 401, message: `Rejected ${secret}` }),
        },
        {
          type: 'finish',
          finishReason: 'stop',
          rawFinishReason: 'stop',
          totalUsage: makeUsage(1, 1),
        },
      ]);

      const events = await collectEvents(
        streamChatEvents(
          {
            provider: 'anthropic',
            apiKey: secret,
            model: 'claude-sonnet-4-6',
            messages: [{ role: 'user', content: 'Hi' }],
          },
          { streamTextFn },
        ),
      );

      expect(events).toEqual([
        { event: 'text-delta', data: { delta: 'partial' } },
        { event: 'error', data: INVALID_KEY_ERROR },
      ]);
      expect(JSON.stringify(events)).not.toContain(secret);
    });

    it('catches mid-stream thrown errors and yields a classified error event', async () => {
      const secret = 'sk-thrown-secret';
      const streamTextFn = vi.fn<StreamTextFn>().mockReturnValue({
        fullStream: (async function* () {
          yield { type: 'text-delta', id: 'txt_1', text: 'before crash' };
          throw new Error(`socket hang up with ${secret}`);
        })(),
      });

      const events = await collectEvents(
        streamChatEvents(
          {
            provider: 'openrouter',
            apiKey: secret,
            model: 'openai/gpt-4.1',
            messages: [{ role: 'user', content: 'Hello' }],
          },
          { streamTextFn },
        ),
      );

      expect(events).toEqual([
        { event: 'text-delta', data: { delta: 'before crash' } },
        { event: 'error', data: PROVIDER_ERROR },
      ]);
      expect(JSON.stringify(events)).not.toContain(secret);
    });

    it('uses the default Vercel AI SDK streamText when no streamTextFn override is passed', async () => {
      const controller = new AbortController();
      controller.abort();

      const events = await collectEvents(
        streamChatEvents({
          provider: 'openai',
          apiKey: 'sk-aborted-secret',
          model: 'gpt-4.1',
          messages: [{ role: 'user', content: 'Abort immediately' }],
          abortSignal: controller.signal,
        }),
      );

      expect(events).toEqual([]);
    });
  });

  describe('createChatSseStream', () => {
    it('encodes async events into UTF-8 SSE frames', async () => {
      async function* source(): AsyncGenerator<ChatSseEvent> {
        yield { event: 'text-delta', data: { delta: 'Hi' } };
        yield {
          event: 'finish',
          data: { finishReason: 'stop', usage: { inputTokens: 3, outputTokens: 2 } },
        };
      }

      expect(await readStreamText(createChatSseStream(source()))).toBe(
        'event: text-delta\ndata: {"delta":"Hi"}\n\n' +
          'event: finish\ndata: {"finishReason":"stop","usage":{"inputTokens":3,"outputTokens":2}}\n\n',
      );
    });

    it('cleans up the underlying iterator when the client cancels the stream', async () => {
      let cleanedUp = false;
      async function* source(): AsyncGenerator<ChatSseEvent> {
        try {
          yield { event: 'text-delta', data: { delta: 'chunk-1' } };
          yield { event: 'text-delta', data: { delta: 'chunk-2' } };
        } finally {
          cleanedUp = true;
        }
      }

      const reader = createChatSseStream(source()).getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect(new TextDecoder().decode(first.value)).toBe(
        'event: text-delta\ndata: {"delta":"chunk-1"}\n\n',
      );

      await reader.cancel();
      expect(cleanedUp).toBe(true);
    });

    it('handles cancellation cleanly when the custom async iterator omits return()', async () => {
      const customIterable: AsyncIterable<ChatSseEvent> = {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              return { done: false, value: { event: 'text-delta', data: { delta: 'c1' } } };
            },
          };
        },
      };

      const reader = createChatSseStream(customIterable).getReader();
      expect((await reader.read()).done).toBe(false);
      await expect(reader.cancel()).resolves.toBeUndefined();
    });

    it('emits a classified error frame and closes cleanly if the event source throws unexpectedly', async () => {
      const secret = 'sk-stream-source-secret';
      async function* failingSource(): AsyncGenerator<ChatSseEvent> {
        yield { event: 'text-delta', data: { delta: 'ok' } };
        throw makeApiCallError({ statusCode: 403, message: `Forbidden ${secret}` });
      }

      const payload = await readStreamText(createChatSseStream(failingSource()));
      expect(payload).toBe(
        'event: text-delta\ndata: {"delta":"ok"}\n\n' +
          'event: error\ndata: {"code":"INVALID_KEY","message":"Provider rejected the API key"}\n\n',
      );
      expect(payload).not.toContain(secret);
    });

    it('forwards providerOptions when an explicit reasoningEffort is supplied', async () => {
      const streamTextFn = mockStreamText([
        { type: 'text-delta', id: '1', text: 'Done' },
        {
          type: 'finish',
          finishReason: 'stop',
          rawFinishReason: 'stop',
          totalUsage: makeUsage(1, 1),
        },
      ]);

      await collectEvents(
        streamChatEvents(
          {
            provider: 'openai',
            apiKey: 'sk-test-reasoning',
            model: 'o4-mini',
            reasoningEffort: 'high',
            messages: [{ role: 'user', content: 'Solve this' }],
          },
          { streamTextFn },
        ),
      );

      expect(streamTextFn).toHaveBeenCalledWith(
        expect.objectContaining({
          providerOptions: { openai: { reasoningEffort: 'high' } },
        }),
      );
    });
  });
});
