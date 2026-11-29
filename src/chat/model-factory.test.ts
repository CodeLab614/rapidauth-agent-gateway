import { asSchema, type streamText } from 'ai';
import { describe, expect, it } from 'vitest';

import type { AgentProvider } from '../contract';
import type { ChatMessage, ChatToolDefinition } from './contract';
import { buildSdkTools, createProviderLanguageModel, toSdkMessages } from './model-factory';

describe('chat model factory', () => {
  describe('createProviderLanguageModel', () => {
    const providerCases: Array<{
      provider: AgentProvider;
      modelId: string;
      expectedProviderPrefix: string;
    }> = [
      {
        provider: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        expectedProviderPrefix: 'anthropic',
      },
      {
        provider: 'openai',
        modelId: 'gpt-4.1',
        expectedProviderPrefix: 'openai',
      },
      {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        expectedProviderPrefix: 'google',
      },
      {
        provider: 'openrouter',
        modelId: 'openai/gpt-4.1',
        expectedProviderPrefix: 'openrouter',
      },
    ];

    it.each(providerCases)(
      'creates a v4 LanguageModel for $provider without leaking the API key',
      ({ provider, modelId, expectedProviderPrefix }) => {
        const secretKey = 'sk-test-secret-never-expose-987654';
        const model = createProviderLanguageModel(provider, secretKey, modelId);

        expect(typeof model).toBe('object');
        if (typeof model === 'string') {
          throw new Error('Expected a LanguageModel object instance');
        }

        expect(model.specificationVersion).toBe('v4');
        expect(model.modelId).toBe(modelId);
        expect(model.provider.startsWith(expectedProviderPrefix)).toBe(true);
        expect(JSON.stringify(model)).not.toContain(secretKey);
      },
    );
  });

  describe('buildSdkTools', () => {
    it('returns an empty ToolSet when no tool definitions are provided', () => {
      expect(buildSdkTools([])).toEqual({});
    });

    it('builds AI SDK tools without execute callbacks and isolates inputSchema objects', async () => {
      const callerSchema: Record<string, unknown> = {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1 },
        },
        required: ['limit'],
      };

      const definitions: ChatToolDefinition[] = [
        {
          name: 'users.list',
          description: 'Lists users in the workspace',
          inputSchema: callerSchema,
        },
        {
          name: 'sessions.count',
          description: 'Counts active sessions',
          inputSchema: { type: 'object', properties: {} },
        },
      ];

      const tools = buildSdkTools(definitions);
      callerSchema.required = ['mutated'];

      expect(Object.keys(tools)).toEqual(['users.list', 'sessions.count']);

      const listTool = tools['users.list'];
      expect(listTool).toBeDefined();
      expect(listTool?.description).toBe('Lists users in the workspace');
      expect(listTool?.execute).toBeUndefined();
      expect(await asSchema(listTool?.inputSchema).jsonSchema).toEqual({
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1 },
        },
        required: ['limit'],
      });

      const countTool = tools['sessions.count'];
      expect(countTool).toBeDefined();
      expect(countTool?.description).toBe('Counts active sessions');
      expect(countTool?.execute).toBeUndefined();
    });
  });

  describe('toSdkMessages', () => {
    it('returns an empty array for empty input', () => {
      expect(toSdkMessages([])).toEqual([]);
    });

    it('converts user and plain assistant messages directly', () => {
      const messages: ChatMessage[] = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
        { role: 'assistant', content: 'Still here.', toolCalls: [] },
      ];

      expect(toSdkMessages(messages)).toEqual([
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
        { role: 'assistant', content: 'Still here.' },
      ]);
    });

    it('converts assistant messages with tool calls (with and without text)', () => {
      const messages: ChatMessage[] = [
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              toolCallId: 'call_1',
              toolName: 'users.list',
              input: { limit: 10 },
            },
          ],
        },
        {
          role: 'assistant',
          content: 'Running two checks.',
          toolCalls: [
            {
              toolCallId: 'call_2',
              toolName: 'users.list',
              input: { limit: 5 },
            },
            {
              toolCallId: 'call_3',
              toolName: 'sessions.count',
              input: {},
            },
          ],
        },
      ];

      expect(toSdkMessages(messages)).toEqual([
        {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'call_1',
              toolName: 'users.list',
              input: { limit: 10 },
            },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Running two checks.' },
            {
              type: 'tool-call',
              toolCallId: 'call_2',
              toolName: 'users.list',
              input: { limit: 5 },
            },
            {
              type: 'tool-call',
              toolCallId: 'call_3',
              toolName: 'sessions.count',
              input: {},
            },
          ],
        },
      ]);
    });

    it('converts tool result messages for string, JSON, and undefined results', () => {
      const messages: ChatMessage[] = [
        {
          role: 'tool',
          toolCallId: 'call_text',
          toolName: 'echo',
          result: 'plain text output',
        },
        {
          role: 'tool',
          toolCallId: 'call_json',
          toolName: 'users.list',
          result: { count: 2, users: ['alice', 'bob'] },
        },
        {
          role: 'tool',
          toolCallId: 'call_primitive',
          toolName: 'sessions.count',
          result: 42,
        },
        {
          role: 'tool',
          toolCallId: 'call_null',
          toolName: 'noop',
          result: null,
        },
        {
          role: 'tool',
          toolCallId: 'call_undef',
          toolName: 'void_action',
          result: undefined,
        },
      ];

      expect(toSdkMessages(messages)).toEqual([
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_text',
              toolName: 'echo',
              output: { type: 'text', value: 'plain text output' },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_json',
              toolName: 'users.list',
              output: { type: 'json', value: { count: 2, users: ['alice', 'bob'] } },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_primitive',
              toolName: 'sessions.count',
              output: { type: 'json', value: 42 },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_null',
              toolName: 'noop',
              output: { type: 'json', value: null },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'call_undef',
              toolName: 'void_action',
              output: { type: 'json', value: null },
            },
          ],
        },
      ]);
    });
  });

  describe('streamText strict type compatibility', () => {
    it('produces options assignable to streamText with zero casts', () => {
      const model = createProviderLanguageModel('openai', 'sk-test', 'gpt-4.1');
      const messages = toSdkMessages([{ role: 'user', content: 'Hello' }]);
      const tools = buildSdkTools([
        {
          name: 'users.list',
          description: 'Lists users',
          inputSchema: { type: 'object', properties: {} },
        },
      ]);

      const streamOptions: Parameters<typeof streamText>[0] = {
        model,
        system: 'You are a helpful assistant.',
        messages,
        tools,
      };

      expect(streamOptions.model).toBe(model);
      expect(streamOptions.messages).toEqual(messages);
      expect(streamOptions.tools).toBe(tools);
    });
  });
});
