import type { ChatSseEvent, ChatStreamErrorCode } from './contract';

// Converts normalized chat events into SSE text frames.
export type ChatSseFormatter = (event: ChatSseEvent) => string;

// Maps an unexpected stream failure into a safe gateway error payload.
export type ChatStreamErrorClassifier = (error: unknown) => {
  code: ChatStreamErrorCode;
  message: string;
};

/**
 * Encodes async chat events as UTF-8 SSE frames and closes the iterator when
 * the downstream client cancels its request.
 */
export function createChatSseStream(
  events: AsyncIterable<ChatSseEvent>,
  formatEvent: ChatSseFormatter,
  classifyError: ChatStreamErrorClassifier,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const iterator = events[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) {
          controller.close();
          return;
        }

        controller.enqueue(encoder.encode(formatEvent(next.value)));
      } catch (error) {
        controller.enqueue(
          encoder.encode(
            formatEvent({
              event: 'error',
              data: classifyError(error),
            }),
          ),
        );
        controller.close();
      }
    },
    async cancel() {
      if (typeof iterator.return === 'function') {
        await iterator.return();
      }
    },
  });
}
