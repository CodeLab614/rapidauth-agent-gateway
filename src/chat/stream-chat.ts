import { APICallError, streamText, type TextStreamPart, type ToolSet } from 'ai';

import type { AgentProvider } from '../contract';
import { isRecord } from '../providers/helpers';
import type {
  ChatFinishReason,
  ChatMessage,
  ChatSseEvent,
  ChatStreamErrorCode,
  ChatToolDefinition,
  ReasoningEffort,
} from './contract';
import { buildSdkTools, createProviderLanguageModel, toSdkMessages } from './model-factory';
import { buildReasoningProviderOptions } from './reasoning-options';

// Safe error payload returned when a provider rejects the decrypted API key.
const INVALID_KEY_STREAM_ERROR: { code: ChatStreamErrorCode; message: string } = {
  code: 'INVALID_KEY',
  message: 'Provider rejected the API key',
};

// Safe error payload returned for all other upstream or unexpected streaming failures.
const PROVIDER_UNAVAILABLE_STREAM_ERROR: { code: ChatStreamErrorCode; message: string } = {
  code: 'PROVIDER_UNAVAILABLE',
  message: 'Provider streaming failed',
};

// Parameters required to execute a streaming chat turn against an LLM provider.
export interface StreamChatParams {
  provider: AgentProvider;
  apiKey: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  system?: string;
  messages: readonly ChatMessage[];
  tools?: readonly ChatToolDefinition[];
  abortSignal?: AbortSignal;
}

// Minimal subset of the Vercel AI SDK `streamText` result consumed by the gateway.
export interface StreamTextLikeResult {
  readonly fullStream: AsyncIterable<TextStreamPart<ToolSet>>;
}

// Injectable `streamText` function signature used for provider execution and testing.
export type StreamTextFn = (
  options: Parameters<typeof streamText<ToolSet>>[0],
) => StreamTextLikeResult;

// Optional overrides accepted by `streamChatEvents`.
export interface StreamChatOptions {
  streamTextFn?: StreamTextFn;
}

// Injectable streaming chat handler signature accepted by the `/v1` router.
export type StreamChatFn = (params: StreamChatParams) => AsyncIterable<ChatSseEvent>;

/**
 * Formats a typed gateway chat SSE event into a standard Server-Sent Events frame.
 */
export function formatSseEvent(event: ChatSseEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/**
 * Normalizes Vercel AI SDK finish reasons into the closed gateway finish reason set.
 */
export function normalizeFinishReason(reason: string | undefined): ChatFinishReason {
  if (reason === 'stop' || reason === 'tool-calls' || reason === 'length') {
    return reason;
  }

  return 'other';
}

/**
 * Checks whether provider diagnostic text indicates Google's invalid API key 400 error.
 */
function hasGoogleInvalidKeyIndicator(text: string): boolean {
  const normalized = text.toLowerCase();
  return normalized.includes('api_key_invalid') || normalized.includes('api key not valid');
}

/**
 * Extracts HTTP status code and internal diagnostic text from an unknown provider error
 * solely for error classification; extracted text is never returned to callers.
 */
function extractProviderErrorInfo(error: unknown): {
  statusCode?: number;
  diagnosticText: string;
} {
  if (APICallError.isInstance(error)) {
    const parts: string[] = [error.message];
    if (typeof error.responseBody === 'string') {
      parts.push(error.responseBody);
    }
    if (error.data !== undefined) {
      try {
        parts.push(JSON.stringify(error.data));
      } catch {
        // Ignore non-serializable provider payload data.
      }
    }
    return {
      statusCode: error.statusCode,
      diagnosticText: parts.join(' '),
    };
  }

  if (isRecord(error)) {
    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : undefined;
    const parts: string[] = [];
    if (typeof error.message === 'string') {
      parts.push(error.message);
    }
    if (typeof error.responseBody === 'string') {
      parts.push(error.responseBody);
    }
    return {
      statusCode,
      diagnosticText: parts.join(' '),
    };
  }

  return { diagnosticText: '' };
}

/**
 * Classifies an upstream streaming failure into a closed gateway SSE error payload
 * without ever leaking raw provider messages, stack traces, or API keys.
 */
export function classifyStreamError(error: unknown): {
  code: ChatStreamErrorCode;
  message: string;
} {
  const { statusCode, diagnosticText } = extractProviderErrorInfo(error);

  if (statusCode === 401 || statusCode === 403) {
    return { ...INVALID_KEY_STREAM_ERROR };
  }

  if (statusCode === 400 && hasGoogleInvalidKeyIndicator(diagnosticText)) {
    return { ...INVALID_KEY_STREAM_ERROR };
  }

  return { ...PROVIDER_UNAVAILABLE_STREAM_ERROR };
}

/**
 * Executes a single streaming chat turn through Vercel AI SDK `streamText` and yields
 * normalized gateway SSE events (`text-delta`, `tool-call`, `finish`, or `error`).
 */
export async function* streamChatEvents(
  params: StreamChatParams,
  options?: StreamChatOptions,
): AsyncGenerator<ChatSseEvent, void, void> {
  const streamTextFn: StreamTextFn = options?.streamTextFn ?? streamText;

  try {
    const model = createProviderLanguageModel(params.provider, params.apiKey, params.model);
    const messages = toSdkMessages(params.messages);
    const tools = params.tools?.length ? buildSdkTools(params.tools) : undefined;
    const providerOptions = buildReasoningProviderOptions(params.provider, params.reasoningEffort);

    const result = streamTextFn({
      model,
      system: params.system,
      messages,
      tools,
      ...(providerOptions
        ? {
            providerOptions: providerOptions as Parameters<
              typeof streamText<ToolSet>
            >[0]['providerOptions'],
          }
        : {}),
      abortSignal: params.abortSignal,
    });

    for await (const part of result.fullStream) {
      if (part.type === 'text-delta') {
        yield {
          event: 'text-delta',
          data: { delta: part.text },
        };
        continue;
      }

      if (part.type === 'tool-call') {
        yield {
          event: 'tool-call',
          data: {
            toolCallId: part.toolCallId,
            toolName: part.toolName,
            input: isRecord(part.input) ? part.input : {},
          },
        };
        continue;
      }

      if (part.type === 'finish') {
        yield {
          event: 'finish',
          data: {
            finishReason: normalizeFinishReason(part.finishReason),
            usage: {
              inputTokens: part.totalUsage?.inputTokens ?? 0,
              outputTokens: part.totalUsage?.outputTokens ?? 0,
            },
          },
        };
        continue;
      }

      if (part.type === 'error') {
        yield {
          event: 'error',
          data: classifyStreamError(part.error),
        };
        return;
      }
    }
  } catch (error) {
    yield {
      event: 'error',
      data: classifyStreamError(error),
    };
  }
}

/**
 * Encodes an async stream of gateway chat SSE events into a UTF-8 `ReadableStream`
 * with clean cancellation when the downstream HTTP client disconnects.
 */
export function createChatSseStream(
  events: AsyncIterable<ChatSseEvent>,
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

        controller.enqueue(encoder.encode(formatSseEvent(next.value)));
      } catch (error) {
        controller.enqueue(
          encoder.encode(
            formatSseEvent({
              event: 'error',
              data: classifyStreamError(error),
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
