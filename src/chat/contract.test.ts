import { describe, expect, it } from 'vitest';

import { AGENT_PROVIDERS, MAX_ENCRYPTED_KEY_LENGTH } from '../contract';
import {
  MAX_CHAT_MESSAGES,
  MAX_CHAT_TOOLS,
  MAX_MESSAGE_CONTENT_LENGTH,
  MAX_MODEL_ID_LENGTH,
  MAX_SYSTEM_PROMPT_LENGTH,
  chatMessageSchema,
  chatFinishSseEventSchema,
  chatStreamRequestSchema,
  chatToolCallSchema,
  chatToolDefinitionSchema,
  type ChatSseEvent,
} from './contract';

// Valid base64 string standing in for an encrypted provider API key payload.
const VALID_ENCRYPTED_KEY = Buffer.from('ciphertext-payload').toString('base64');

describe('chat contract', () => {
  it('exports the expected contract limits', () => {
    expect(MAX_CHAT_MESSAGES).toBe(100);
    expect(MAX_SYSTEM_PROMPT_LENGTH).toBe(16_000);
    expect(MAX_CHAT_TOOLS).toBe(64);
    expect(MAX_MODEL_ID_LENGTH).toBe(200);
    expect(MAX_MESSAGE_CONTENT_LENGTH).toBe(64_000);
  });

  describe('chatToolCallSchema', () => {
    it('accepts a valid tool call with object input', () => {
      const parsed = chatToolCallSchema.parse({
        toolCallId: 'call_123',
        toolName: 'users.list',
        input: { limit: 10, active: true },
      });

      expect(parsed).toEqual({
        toolCallId: 'call_123',
        toolName: 'users.list',
        input: { limit: 10, active: true },
      });
    });

    it('rejects invalid toolCallId, toolName, or non-object input', () => {
      expect(
        chatToolCallSchema.safeParse({
          toolCallId: '',
          toolName: 'users.list',
          input: {},
        }).success,
      ).toBe(false);

      expect(
        chatToolCallSchema.safeParse({
          toolCallId: 'c'.repeat(201),
          toolName: 'users.list',
          input: {},
        }).success,
      ).toBe(false);

      expect(
        chatToolCallSchema.safeParse({
          toolCallId: 'call_1',
          toolName: '',
          input: {},
        }).success,
      ).toBe(false);

      expect(
        chatToolCallSchema.safeParse({
          toolCallId: 'call_1',
          toolName: 't'.repeat(129),
          input: {},
        }).success,
      ).toBe(false);

      expect(
        chatToolCallSchema.safeParse({
          toolCallId: 'call_1',
          toolName: 'users.list',
          input: ['not-an-object'],
        }).success,
      ).toBe(false);
    });
  });

  describe('chatMessageSchema', () => {
    it('validates user messages including max length boundaries', () => {
      expect(
        chatMessageSchema.parse({
          role: 'user',
          content: 'Hello gateway',
        }),
      ).toEqual({
        role: 'user',
        content: 'Hello gateway',
      });

      expect(
        chatMessageSchema.safeParse({
          role: 'user',
          content: 'a'.repeat(MAX_MESSAGE_CONTENT_LENGTH),
        }).success,
      ).toBe(true);

      expect(
        chatMessageSchema.safeParse({
          role: 'user',
          content: '',
        }).success,
      ).toBe(false);

      expect(
        chatMessageSchema.safeParse({
          role: 'user',
          content: 'a'.repeat(MAX_MESSAGE_CONTENT_LENGTH + 1),
        }).success,
      ).toBe(false);
    });

    it('validates assistant messages with text, tool calls, or both', () => {
      expect(
        chatMessageSchema.parse({
          role: 'assistant',
          content: 'Here are the users.',
        }),
      ).toEqual({
        role: 'assistant',
        content: 'Here are the users.',
      });

      const toolCall = {
        toolCallId: 'call_1',
        toolName: 'users.list',
        input: { limit: 5 },
      };

      expect(
        chatMessageSchema.parse({
          role: 'assistant',
          content: '',
          toolCalls: [toolCall],
        }),
      ).toEqual({
        role: 'assistant',
        content: '',
        toolCalls: [toolCall],
      });

      expect(
        chatMessageSchema.parse({
          role: 'assistant',
          content: 'Checking now...',
          toolCalls: [toolCall],
        }),
      ).toEqual({
        role: 'assistant',
        content: 'Checking now...',
        toolCalls: [toolCall],
      });
    });

    it('rejects assistant messages with neither content nor tool calls', () => {
      expect(
        chatMessageSchema.safeParse({
          role: 'assistant',
          content: '',
        }).success,
      ).toBe(false);

      expect(
        chatMessageSchema.safeParse({
          role: 'assistant',
          content: '',
          toolCalls: [],
        }).success,
      ).toBe(false);

      expect(
        chatMessageSchema.safeParse({
          role: 'assistant',
          content: 'a'.repeat(MAX_MESSAGE_CONTENT_LENGTH + 1),
        }).success,
      ).toBe(false);
    });

    it('validates tool result messages with arbitrary result payloads', () => {
      expect(
        chatMessageSchema.parse({
          role: 'tool',
          toolCallId: 'call_1',
          toolName: 'users.list',
          result: { count: 2, items: ['a', 'b'] },
        }),
      ).toEqual({
        role: 'tool',
        toolCallId: 'call_1',
        toolName: 'users.list',
        result: { count: 2, items: ['a', 'b'] },
      });

      expect(
        chatMessageSchema.safeParse({
          role: 'tool',
          toolCallId: 'call_2',
          toolName: 'users.list',
          result: 'done',
        }).success,
      ).toBe(true);

      expect(
        chatMessageSchema.safeParse({
          role: 'tool',
          toolCallId: 'call_3',
          toolName: 'users.list',
          result: null,
        }).success,
      ).toBe(true);

      expect(
        chatMessageSchema.safeParse({
          role: 'tool',
          toolCallId: '',
          toolName: 'users.list',
          result: 'ok',
        }).success,
      ).toBe(false);
    });

    it('rejects unsupported roles', () => {
      expect(
        chatMessageSchema.safeParse({
          role: 'system',
          content: 'System prompts belong in the top-level system field',
        }).success,
      ).toBe(false);
    });
  });

  describe('chatToolDefinitionSchema', () => {
    it('accepts valid tool names, descriptions, and input schemas', () => {
      const parsed = chatToolDefinitionSchema.parse({
        name: 'users.list_active-v2',
        description: 'Lists active users in the workspace',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number' },
          },
        },
      });

      expect(parsed.name).toBe('users.list_active-v2');
    });

    it('rejects invalid tool names, descriptions, and input schemas', () => {
      const validTool = {
        name: 'users.list',
        description: 'Lists users',
        inputSchema: { type: 'object' },
      };

      expect(chatToolDefinitionSchema.safeParse({ ...validTool, name: '' }).success).toBe(false);
      expect(
        chatToolDefinitionSchema.safeParse({ ...validTool, name: 'invalid name' }).success,
      ).toBe(false);
      expect(chatToolDefinitionSchema.safeParse({ ...validTool, name: 'a/b' }).success).toBe(false);
      expect(
        chatToolDefinitionSchema.safeParse({ ...validTool, name: 'a'.repeat(129) }).success,
      ).toBe(false);
      expect(chatToolDefinitionSchema.safeParse({ ...validTool, description: '' }).success).toBe(
        false,
      );
      expect(
        chatToolDefinitionSchema.safeParse({ ...validTool, description: 'd'.repeat(2001) }).success,
      ).toBe(false);
      expect(chatToolDefinitionSchema.safeParse({ ...validTool, inputSchema: null }).success).toBe(
        false,
      );
    });
  });

  describe('chatStreamRequestSchema', () => {
    it.each(AGENT_PROVIDERS)('accepts a minimal valid request for provider %s', (provider) => {
      const parsed = chatStreamRequestSchema.parse({
        provider,
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: '  test-model-v1  ',
        messages: [{ role: 'user', content: 'Hello' }],
      });

      expect(parsed).toEqual({
        provider,
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: 'test-model-v1',
        messages: [{ role: 'user', content: 'Hello' }],
      });
    });

    it('accepts optional system prompt and unique tool definitions up to limits', () => {
      const tools = Array.from({ length: MAX_CHAT_TOOLS }, (_, index) => ({
        name: `tool_${index}`,
        description: `Tool number ${index}`,
        inputSchema: { type: 'object' },
      }));

      const messages = Array.from({ length: MAX_CHAT_MESSAGES }, (_, index) => ({
        role: 'user' as const,
        content: `Message ${index}`,
      }));

      const parsed = chatStreamRequestSchema.parse({
        provider: 'anthropic',
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: 'claude-sonnet-4-6',
        system: 's'.repeat(MAX_SYSTEM_PROMPT_LENGTH),
        systemContext: 'c'.repeat(MAX_SYSTEM_PROMPT_LENGTH),
        messages,
        tools,
      });

      expect(parsed.messages).toHaveLength(MAX_CHAT_MESSAGES);
      expect(parsed.tools).toHaveLength(MAX_CHAT_TOOLS);
      expect(parsed.systemContext).toHaveLength(MAX_SYSTEM_PROMPT_LENGTH);
    });

    it('accepts valid telemetry identifiers and rejects invalid ones', () => {
      const base = {
        provider: 'openai' as const,
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: 'gpt-4.1',
        messages: [{ role: 'user' as const, content: 'Hi' }],
      };
      const telemetry = {
        turnId: '0123456789abcdef0123456789abcdef',
        sessionId: 'conversation-123',
        userId: 'a'.repeat(64),
        pluginVersion: '0.8.0',
        locale: 'es-MX',
        round: 0,
      };

      expect(chatStreamRequestSchema.safeParse({ ...base, telemetry }).success).toBe(true);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          telemetry: { ...telemetry, turnId: 'not-a-trace-id' },
        }).success,
      ).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          telemetry: { ...telemetry, round: -1 },
        }).success,
      ).toBe(false);
    });

    it('rejects duplicate tool names', () => {
      const result = chatStreamRequestSchema.safeParse({
        provider: 'openai',
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: 'gpt-4.1',
        messages: [{ role: 'user', content: 'Run tool' }],
        tools: [
          { name: 'users.list', description: 'First', inputSchema: { type: 'object' } },
          { name: 'users.list', description: 'Duplicate', inputSchema: { type: 'object' } },
        ],
      });

      expect(result.success).toBe(false);
    });

    it('rejects invalid provider, encryptedKey, model, system, messages, and tools limits', () => {
      const base = {
        provider: 'openai' as const,
        encryptedKey: VALID_ENCRYPTED_KEY,
        model: 'gpt-4.1',
        messages: [{ role: 'user' as const, content: 'Hi' }],
      };

      expect(chatStreamRequestSchema.safeParse({ ...base, provider: 'azure' }).success).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({ ...base, encryptedKey: 'not-base64!' }).success,
      ).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          encryptedKey: 'A'.repeat(MAX_ENCRYPTED_KEY_LENGTH + 4),
        }).success,
      ).toBe(false);
      expect(chatStreamRequestSchema.safeParse({ ...base, model: '   ' }).success).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({ ...base, model: 'm'.repeat(MAX_MODEL_ID_LENGTH + 1) })
          .success,
      ).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          system: 's'.repeat(MAX_SYSTEM_PROMPT_LENGTH + 1),
        }).success,
      ).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          systemContext: 'c'.repeat(MAX_SYSTEM_PROMPT_LENGTH + 1),
        }).success,
      ).toBe(false);
      expect(chatStreamRequestSchema.safeParse({ ...base, systemContext: 42 }).success).toBe(false);
      expect(chatStreamRequestSchema.safeParse({ ...base, messages: [] }).success).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          messages: Array.from({ length: MAX_CHAT_MESSAGES + 1 }, () => ({
            role: 'user' as const,
            content: 'x',
          })),
        }).success,
      ).toBe(false);
      expect(
        chatStreamRequestSchema.safeParse({
          ...base,
          tools: Array.from({ length: MAX_CHAT_TOOLS + 1 }, (_, index) => ({
            name: `tool_${index}`,
            description: 'desc',
            inputSchema: {},
          })),
        }).success,
      ).toBe(false);
    });
  });

  describe('ChatSseEvent type contract', () => {
    it('supports all four v1 SSE event variants', () => {
      const events: ChatSseEvent[] = [
        { event: 'text-delta', data: { delta: 'Hello' } },
        {
          event: 'tool-call',
          data: { toolCallId: 'call_1', toolName: 'users.list', input: { limit: 5 } },
        },
        {
          event: 'finish',
          data: { finishReason: 'stop', usage: { inputTokens: 12, outputTokens: 8 } },
        },
        {
          event: 'error',
          data: { code: 'PROVIDER_UNAVAILABLE', message: 'Upstream timeout' },
        },
      ];

      expect(events.map((item) => item.event)).toEqual([
        'text-delta',
        'tool-call',
        'finish',
        'error',
      ]);
    });
  });

  describe('chatFinishSseEventSchema', () => {
    it('accepts extended usage and timing values while preserving old finish payloads', () => {
      expect(
        chatFinishSseEventSchema.safeParse({
          event: 'finish',
          data: {
            finishReason: 'stop',
            usage: {
              inputTokens: 10,
              outputTokens: 5,
              cachedInputTokens: 4,
              cacheWriteTokens: 2,
              reasoningTokens: 2,
            },
            timings: { firstTokenMs: 90, totalMs: 420 },
          },
        }).success,
      ).toBe(true);
      expect(
        chatFinishSseEventSchema.safeParse({
          event: 'finish',
          data: { finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } },
        }).success,
      ).toBe(true);
    });
  });
});
