import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
  jsonSchema,
  tool,
  type AssistantModelMessage,
  type JSONSchema7,
  type JSONValue,
  type LanguageModel,
  type ModelMessage,
  type TextPart,
  type ToolCallPart,
  type ToolModelMessage,
  type ToolResultPart,
  type ToolSet,
} from 'ai';

import type { AgentProvider } from '../contract';
import type { ChatMessage, ChatToolDefinition } from './contract';

// Registry mapping each supported v1 provider to its Vercel AI SDK language model factory.
const PROVIDER_MODEL_FACTORIES: Record<
  AgentProvider,
  (apiKey: string, modelId: string) => LanguageModel
> = {
  anthropic: (apiKey, modelId) => createAnthropic({ apiKey })(modelId),
  openai: (apiKey, modelId) => createOpenAI({ apiKey })(modelId),
  google: (apiKey, modelId) => createGoogleGenerativeAI({ apiKey })(modelId),
  openrouter: (apiKey, modelId) => createOpenRouter({ apiKey }).chat(modelId),
};

/**
 * Instantiates a Vercel AI SDK `LanguageModel` for the requested provider and model ID
 * using the decrypted provider API key without storing or exposing key material.
 */
export function createProviderLanguageModel(
  provider: AgentProvider,
  apiKey: string,
  modelId: string,
): LanguageModel {
  return PROVIDER_MODEL_FACTORIES[provider](apiKey, modelId);
}

/**
 * Converts gateway chat tool definitions into a Vercel AI SDK `ToolSet` without `execute`
 * callbacks so tool calls are emitted back to the caller over the SSE stream.
 */
export function buildSdkTools(definitions: readonly ChatToolDefinition[]): ToolSet {
  const tools: ToolSet = {};

  for (const definition of definitions) {
    const schema: JSONSchema7 = { ...definition.inputSchema };
    tools[definition.name] = tool({
      description: definition.description,
      inputSchema: jsonSchema<Record<string, unknown>>(schema),
    });
  }

  return tools;
}

/**
 * Normalizes a non-string tool result into a plain JSON value accepted by the AI SDK.
 */
function toJsonValue(value: unknown): JSONValue {
  const serialized = JSON.stringify(value);
  return serialized === undefined ? null : (JSON.parse(serialized) as JSONValue);
}

/**
 * Maps an arbitrary gateway tool execution result into an AI SDK `ToolResultPart` output.
 */
function toToolResultOutput(result: unknown): ToolResultPart['output'] {
  if (typeof result === 'string') {
    return { type: 'text', value: result };
  }

  return { type: 'json', value: toJsonValue(result) };
}

/**
 * Converts gateway contract messages (`user`, `assistant`, `tool`) into Vercel AI SDK
 * `ModelMessage[]` ready to pass directly into `streamText`.
 */
export function toSdkMessages(messages: readonly ChatMessage[]): ModelMessage[] {
  return messages.map((message): ModelMessage => {
    if (message.role === 'user') {
      return {
        role: 'user',
        content: message.content,
      };
    }

    if (message.role === 'assistant') {
      if (!message.toolCalls || message.toolCalls.length === 0) {
        return {
          role: 'assistant',
          content: message.content,
        };
      }

      const parts: Array<TextPart | ToolCallPart> = [];
      if (message.content.length > 0) {
        parts.push({ type: 'text', text: message.content });
      }

      for (const call of message.toolCalls) {
        parts.push({
          type: 'tool-call',
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: call.input,
        });
      }

      const assistantMessage: AssistantModelMessage = {
        role: 'assistant',
        content: parts,
      };
      return assistantMessage;
    }

    const toolMessage: ToolModelMessage = {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: message.toolCallId,
          toolName: message.toolName,
          output: toToolResultOutput(message.result),
        },
      ],
    };
    return toolMessage;
  });
}
