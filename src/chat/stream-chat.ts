import { APICallError, streamText, type TextStreamPart, type ToolSet } from 'ai';

import type { AgentProvider } from '../contract';
import type { ChatTelemetry } from './contract';
import type { TelemetryService } from '../telemetry/telemetry';
import { isRecord } from '../providers/helpers';
import { createChatStreamTelemetry } from './stream-chat-telemetry';
import type {
  ChatFinishReason,
  ChatMessage,
  ChatSseEvent,
  ChatStreamErrorCode,
  ChatToolDefinition,
  ChatUsage,
  ReasoningEffort,
} from './contract';
import { buildSdkTools, createProviderLanguageModel, toSdkMessages } from './model-factory';
import { buildPrompt } from './prompt-layout';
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
  systemContext?: string;
  messages: readonly ChatMessage[];
  tools?: readonly ChatToolDefinition[];
  abortSignal?: AbortSignal;
  telemetry?: ChatTelemetry;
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
  telemetryService?: TelemetryService;
  now?: () => number;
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
  const now = options?.now ?? (() => performance.now());
  const startedAt = now();
  let firstTokenMs: number | undefined;
  const chatTelemetry = createChatStreamTelemetry(
    params.telemetry
      ? {
          telemetry: params.telemetry,
          provider: params.provider,
          model: params.model,
          reasoningEffort: params.reasoningEffort,
          input: {
            system: params.system,
            systemContext: params.systemContext,
            messages: params.messages,
            tools: params.tools,
          },
        }
      : undefined,
    options?.telemetryService,
  );
  const observation = chatTelemetry?.observation;
  let observationFinished = false;
  const finishObservation = (timings?: {
    firstTokenMs: number;
    totalMs: number;
    usage?: ChatUsage;
  }) => {
    if (observation !== undefined && !observationFinished) {
      observationFinished = true;
      chatTelemetry?.finish(timings);
    }
  };

  try {
    const model = createProviderLanguageModel(params.provider, params.apiKey, params.model);
    const prompt = buildPrompt(
      params.provider,
      params.model,
      params.system,
      params.systemContext,
      toSdkMessages(params.messages),
    );
    const tools = params.tools?.length ? buildSdkTools(params.tools) : undefined;
    const providerOptions = buildReasoningProviderOptions(
      params.provider,
      params.model,
      params.reasoningEffort,
    );

    const requestOptions = {
      model,
      system: prompt.system,
      messages: prompt.messages,
      ...(prompt.messages.some((message) => message.role === 'system')
        ? { allowSystemInMessages: true }
        : {}),
      tools,
      ...(providerOptions
        ? {
            providerOptions: providerOptions as Parameters<
              typeof streamText<ToolSet>
            >[0]['providerOptions'],
          }
        : {}),
      abortSignal: params.abortSignal,
      ...(chatTelemetry ? { telemetry: chatTelemetry.sdkTelemetry } : {}),
    } satisfies Parameters<typeof streamText<ToolSet>>[0];
    const result = observation
      ? observation.run(() => streamTextFn(requestOptions))
      : streamTextFn(requestOptions);
    const iterator = result.fullStream[Symbol.asyncIterator]();

    while (true) {
      const next = observation
        ? await observation.run(() => iterator.next())
        : await iterator.next();
      if (next.done) break;
      const part = next.value;
      if (part.type === 'text-delta') {
        firstTokenMs ??= Math.max(0, now() - startedAt);
        chatTelemetry?.recordTextDelta(part.text);
        yield {
          event: 'text-delta',
          data: { delta: part.text },
        };
        continue;
      }

      if (part.type === 'tool-call') {
        firstTokenMs ??= Math.max(0, now() - startedAt);
        chatTelemetry?.recordToolCall({
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: isRecord(part.input) ? part.input : {},
        });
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
        const totalMs = Math.max(0, now() - startedAt);
        const totalUsage = part.totalUsage;
        const cachedInputTokens = totalUsage?.inputTokenDetails.cacheReadTokens;
        // Preserves cache creation counts for clients and telemetry.
        const cacheWriteTokens = totalUsage?.inputTokenDetails.cacheWriteTokens;
        const reasoningTokens = totalUsage?.outputTokenDetails.reasoningTokens;
        // Carries provider-reported cache usage through SSE and Langfuse telemetry.
        const usage = {
          inputTokens: totalUsage?.inputTokens ?? 0,
          outputTokens: totalUsage?.outputTokens ?? 0,
          ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
          ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        };
        firstTokenMs ??= totalMs;
        finishObservation({ firstTokenMs, totalMs, usage });
        yield {
          event: 'finish',
          data: {
            finishReason: normalizeFinishReason(part.finishReason),
            usage,
            timings: { firstTokenMs, totalMs },
          },
        };
        continue;
      }

      if (part.type === 'error') {
        const totalMs = Math.max(0, now() - startedAt);
        finishObservation({ firstTokenMs: firstTokenMs ?? totalMs, totalMs });
        yield {
          event: 'error',
          data: classifyStreamError(part.error),
        };
        return;
      }
    }
  } catch (error) {
    const totalMs = Math.max(0, now() - startedAt);
    finishObservation({ firstTokenMs: firstTokenMs ?? totalMs, totalMs });
    yield {
      event: 'error',
      data: classifyStreamError(error),
    };
  } finally {
    const totalMs = Math.max(0, now() - startedAt);
    finishObservation({ firstTokenMs: firstTokenMs ?? totalMs, totalMs });
  }
}
