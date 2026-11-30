import { describe, expect, it } from 'vitest';

import type { ChatSseEvent } from './contract';
import { createChatSseStream } from './sse-stream';

const formatEvent = (event: ChatSseEvent) =>
  `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
const classifyError = () => ({ code: 'PROVIDER_UNAVAILABLE' as const, message: 'Safe error' });

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let output = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) return output + decoder.decode();
    output += decoder.decode(chunk.value, { stream: true });
  }
}

describe('createChatSseStream', () => {
  it('encodes async events into UTF-8 SSE frames', async () => {
    async function* source(): AsyncGenerator<ChatSseEvent> {
      yield { event: 'text-delta', data: { delta: 'Hi' } };
      yield {
        event: 'finish',
        data: { finishReason: 'stop', usage: { inputTokens: 3, outputTokens: 2 } },
      };
    }

    expect(await readStream(createChatSseStream(source(), formatEvent, classifyError))).toBe(
      'event: text-delta\ndata: {"delta":"Hi"}\n\n' +
        'event: finish\ndata: {"finishReason":"stop","usage":{"inputTokens":3,"outputTokens":2}}\n\n',
    );
  });

  it('closes the source iterator when the client cancels', async () => {
    let cleanedUp = false;
    async function* source(): AsyncGenerator<ChatSseEvent> {
      try {
        yield { event: 'text-delta', data: { delta: 'chunk' } };
      } finally {
        cleanedUp = true;
      }
    }

    const reader = createChatSseStream(source(), formatEvent, classifyError).getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    expect(cleanedUp).toBe(true);
  });

  it('cancels iterables without a return method', async () => {
    const source: AsyncIterable<ChatSseEvent> = {
      [Symbol.asyncIterator]() {
        return {
          next: async () => ({
            done: false,
            value: { event: 'text-delta', data: { delta: 'c1' } },
          }),
        };
      },
    };
    const reader = createChatSseStream(source, formatEvent, classifyError).getReader();
    expect((await reader.read()).done).toBe(false);
    await expect(reader.cancel()).resolves.toBeUndefined();
  });

  it('emits a safe error frame when reading the event source fails', async () => {
    async function* source(): AsyncGenerator<ChatSseEvent> {
      yield { event: 'text-delta', data: { delta: 'ok' } };
      throw new Error('private provider detail');
    }

    const result = await readStream(createChatSseStream(source(), formatEvent, classifyError));
    expect(result).toContain(
      'event: error\ndata: {"code":"PROVIDER_UNAVAILABLE","message":"Safe error"}\n\n',
    );
    expect(result).not.toContain('private provider detail');
  });
});
