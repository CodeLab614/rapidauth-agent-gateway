import { z } from 'zod';

import { agentProviderSchema, keyTestRequestSchema } from '../contract';

// Maximum number of conversation messages accepted in a single chat stream request.
export const MAX_CHAT_MESSAGES = 100;

// Maximum character length allowed for the optional system prompt.
export const MAX_SYSTEM_PROMPT_LENGTH = 16_000;

// Maximum number of tool definitions accepted in a single chat stream request.
export const MAX_CHAT_TOOLS = 64;

// Maximum character length allowed for a provider model identifier.
export const MAX_MODEL_ID_LENGTH = 200;

// Maximum character length allowed for a single message's text content.
export const MAX_MESSAGE_CONTENT_LENGTH = 64_000;

// Maximum character length allowed for a tool call identifier.
const MAX_TOOL_CALL_ID_LENGTH = 200;

// Maximum character length allowed for a tool name.
const MAX_TOOL_NAME_LENGTH = 128;

// Maximum character length allowed for a tool description.
const MAX_TOOL_DESCRIPTION_LENGTH = 2000;

// Matches valid tool names made of ASCII letters, digits, dots, underscores, and hyphens.
const TOOL_NAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

// Zod schema for a tool invocation recorded on an assistant turn.
export const chatToolCallSchema = z.object({
  toolCallId: z.string().min(1).max(MAX_TOOL_CALL_ID_LENGTH),
  toolName: z.string().min(1).max(MAX_TOOL_NAME_LENGTH),
  input: z.record(z.string(), z.unknown()),
});

// Tool invocation recorded on an assistant turn.
export type ChatToolCall = z.infer<typeof chatToolCallSchema>;

// Zod schema for a user message in the conversation history.
const userChatMessageSchema = z.object({
  role: z.literal('user'),
  content: z.string().min(1).max(MAX_MESSAGE_CONTENT_LENGTH),
});

// Zod schema for an assistant message, which must carry text content or tool calls.
const assistantChatMessageSchema = z
  .object({
    role: z.literal('assistant'),
    content: z.string().max(MAX_MESSAGE_CONTENT_LENGTH),
    toolCalls: z.array(chatToolCallSchema).optional(),
  })
  .refine((message) => message.content.length > 0 || (message.toolCalls?.length ?? 0) > 0, {
    message: 'Assistant message must include non-empty content or at least one tool call',
  });

// Zod schema for a tool execution result message in the conversation history.
const toolChatMessageSchema = z.object({
  role: z.literal('tool'),
  toolCallId: z.string().min(1).max(MAX_TOOL_CALL_ID_LENGTH),
  toolName: z.string().min(1).max(MAX_TOOL_NAME_LENGTH),
  result: z.unknown(),
});

// Zod schema for a conversation message discriminated by `role`.
export const chatMessageSchema = z.discriminatedUnion('role', [
  userChatMessageSchema,
  assistantChatMessageSchema,
  toolChatMessageSchema,
]);

// Validated conversation message accepted by POST /v1/chat/stream.
export type ChatMessage = z.infer<typeof chatMessageSchema>;

// Zod schema for a callable tool definition declared in a chat stream request.
export const chatToolDefinitionSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(MAX_TOOL_NAME_LENGTH)
    .regex(
      TOOL_NAME_PATTERN,
      'Tool name may only contain letters, digits, dots, underscores, and hyphens',
    ),
  description: z.string().min(1).max(MAX_TOOL_DESCRIPTION_LENGTH),
  inputSchema: z.record(z.string(), z.unknown()),
});

// Tool definition supplied by the caller for model tool calling.
export type ChatToolDefinition = z.infer<typeof chatToolDefinitionSchema>;

// Closed list of unified reasoning effort levels supported across providers.
export const REASONING_EFFORTS = ['auto', 'low', 'medium', 'high'] as const;

// Zod schema for the optional unified reasoning effort level.
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);

// Unified reasoning effort level requested by the caller.
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

// Zod schema for telemetry correlation metadata attached to a chat turn.
export const chatTelemetrySchema = z.object({
  turnId: z.string().regex(/^[0-9a-f]{32}$/),
  sessionId: z.string().min(1),
  userId: z.string().regex(/^[0-9a-f]{64}$/),
  pluginVersion: z.string().min(1),
  locale: z.string().min(1),
  round: z.number().int().nonnegative(),
});

// Validated telemetry metadata for a single chat turn.
export type ChatTelemetry = z.infer<typeof chatTelemetrySchema>;

// Zod schema for POST /v1/chat/stream request payloads.
export const chatStreamRequestSchema = z.object({
  provider: agentProviderSchema,
  encryptedKey: keyTestRequestSchema.shape.encryptedKey,
  model: z.string().trim().min(1).max(MAX_MODEL_ID_LENGTH),
  reasoningEffort: reasoningEffortSchema.optional(),
  system: z.string().max(MAX_SYSTEM_PROMPT_LENGTH).optional(),
  systemContext: z.string().max(MAX_SYSTEM_PROMPT_LENGTH).optional(),
  messages: z.array(chatMessageSchema).min(1).max(MAX_CHAT_MESSAGES),
  tools: z
    .array(chatToolDefinitionSchema)
    .max(MAX_CHAT_TOOLS)
    .refine((tools) => new Set(tools.map((tool) => tool.name)).size === tools.length, {
      message: 'Tool names must be unique',
    })
    .optional(),
  telemetry: chatTelemetrySchema.optional(),
});

// Validated POST /v1/chat/stream request payload.
export type ChatStreamRequest = z.infer<typeof chatStreamRequestSchema>;

// Normalized finish reason emitted in the SSE `finish` event.
export type ChatFinishReason = 'stop' | 'tool-calls' | 'length' | 'other';

// Token usage counters emitted in the SSE `finish` event.
export interface ChatUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  // Provider-reported input tokens newly written into the prompt cache.
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

// Zod schema for optional token details included in finish events.
const chatUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
});

// Zod schema for timing details included in finish events.
const chatTimingsSchema = z.object({
  firstTokenMs: z.number().nonnegative(),
  totalMs: z.number().nonnegative(),
});

// Zod schema for the normalized SSE finish event payload.
export const chatFinishSseEventSchema = z.object({
  event: z.literal('finish'),
  data: z.object({
    finishReason: z.enum(['stop', 'tool-calls', 'length', 'other']),
    usage: chatUsageSchema,
    timings: chatTimingsSchema.optional(),
  }),
});

// Closed error codes emitted in the SSE `error` event once streaming has started.
export type ChatStreamErrorCode = 'INVALID_KEY' | 'PROVIDER_UNAVAILABLE';

// SSE event carrying an incremental assistant text delta.
export interface ChatTextDeltaSseEvent {
  event: 'text-delta';
  data: {
    delta: string;
  };
}

// SSE event carrying a model-requested tool call for the caller to execute.
export interface ChatToolCallSseEvent {
  event: 'tool-call';
  data: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
  };
}

// SSE event emitted when generation completes with finish reason and token usage.
export interface ChatFinishSseEvent {
  event: 'finish';
  data: {
    finishReason: ChatFinishReason;
    usage: ChatUsage;
    timings?: {
      firstTokenMs: number;
      totalMs: number;
    };
  };
}

// SSE event emitted when an upstream provider error interrupts an active stream.
export interface ChatErrorSseEvent {
  event: 'error';
  data: {
    code: ChatStreamErrorCode;
    message: string;
  };
}

// Discriminated union of all Server-Sent Events emitted by POST /v1/chat/stream.
export type ChatSseEvent =
  ChatTextDeltaSseEvent | ChatToolCallSseEvent | ChatFinishSseEvent | ChatErrorSseEvent;
