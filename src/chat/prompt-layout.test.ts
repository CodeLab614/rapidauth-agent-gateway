import { streamText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatSseEvent } from './contract';
import { buildPrompt } from './prompt-layout';
import { streamChatEvents } from './stream-chat';

// Fake upstream error forces real providers to serialize and send a request without making network calls.
const FAKE_UPSTREAM_ERROR = new Response(
  JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'fixture' } }),
  { status: 400, headers: { 'content-type': 'application/json' } },
);

// Restores global fetch after tests that capture provider HTTP requests.
afterEach(() => {
  vi.unstubAllGlobals();
});

// Collects the gateway events while a provider request is serialized by the real AI SDK.
async function collectEvents(events: AsyncIterable<ChatSseEvent>): Promise<ChatSseEvent[]> {
  const collected: ChatSseEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

// Sends one request through the real AI SDK provider and captures its HTTP JSON body.
async function captureProviderRequest(
  params: Parameters<typeof streamChatEvents>[0],
  onWarning?: (warnings: unknown[]) => void,
) {
  let requestBody = '';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_input: unknown, init?: RequestInit) => {
      requestBody = typeof init?.body === 'string' ? init.body : '';
      return FAKE_UPSTREAM_ERROR.clone();
    }),
  );
  await collectEvents(
    streamChatEvents(params, {
      streamTextFn: (options) =>
        streamText({
          ...options,
          onWarning: ({ warnings }) => onWarning?.(warnings),
        }),
    }),
  );
  return JSON.parse(requestBody) as Record<string, unknown>;
}

describe('prompt layout', () => {
  it('joins instruction combinations and omits empty prompt messages safely', () => {
    expect(buildPrompt('openai', 'gpt-4.1', 'Fixed', 'Context', []).system).toBe(
      'Fixed\n\nContext',
    );
    expect(buildPrompt('openai', 'gpt-4.1', 'Fixed', undefined, []).system).toBe('Fixed');
    expect(buildPrompt('openai', 'gpt-4.1', undefined, 'Context', []).system).toBe('Context');
    expect(buildPrompt('openai', 'gpt-4.1', undefined, undefined, [])).toEqual({
      system: undefined,
      messages: [],
    });
    expect(buildPrompt('anthropic', 'claude-sonnet-4-6', undefined, undefined, [])).toEqual({
      messages: [],
    });
  });

  it('sends tools, cached fixed system, context, and cached final history through Anthropic', async () => {
    const body = await captureProviderRequest({
      provider: 'anthropic',
      apiKey: 'anthropic-test-key',
      model: 'claude-sonnet-4-6',
      system: 'Fixed rules',
      systemContext: 'Person context',
      messages: [{ role: 'user', content: 'Question' }],
      tools: [{ name: 'users.list', description: 'List users', inputSchema: { type: 'object' } }],
    });
    const system = body.system as Array<Record<string, unknown>>;
    const messages = body.messages as Array<Record<string, unknown>>;

    expect(body.tools).toHaveLength(1);
    expect(system[0]).toMatchObject({
      type: 'text',
      text: 'Fixed rules',
      cache_control: { type: 'ephemeral' },
    });
    expect(system[1]).toMatchObject({ type: 'text', text: 'Person context' });
    expect(system[1]).not.toHaveProperty('cache_control');
    expect(JSON.stringify(messages.at(-1))).toContain('"cache_control":{"type":"ephemeral"}');
    expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(2);
  });

  it('sends adaptive thinking and high effort for Opus 5.5 without warnings or losing cache markers', async () => {
    // Captures AI SDK provider warnings for this real provider request.
    const warnings: unknown[] = [];
    // Serialized request emitted by the real Anthropic provider using the fake fetch.
    const body = await captureProviderRequest(
      {
        provider: 'anthropic',
        apiKey: 'anthropic-test-key',
        model: 'claude-opus-5-5',
        reasoningEffort: 'high',
        system: 'Fixed rules',
        systemContext: 'Person context',
        messages: [{ role: 'user', content: 'Question' }],
      },
      (providerWarnings) => warnings.push(...providerWarnings),
    );

    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect(body.output_config).toEqual({ effort: 'high' });
    expect(body.thinking).not.toHaveProperty('budget_tokens');
    expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it('keeps OpenRouter Anthropic effort in its reasoning field', async () => {
    // Serialized request emitted by the real OpenRouter provider using the fake fetch.
    const body = await captureProviderRequest({
      provider: 'openrouter',
      apiKey: 'openrouter-test-key',
      model: 'anthropic/claude-opus-5-5',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: 'Question' }],
    });

    expect(body.reasoning).toEqual({ effort: 'high' });
  });

  it('keeps one marked system block for legacy requests without systemContext', async () => {
    const body = await captureProviderRequest({
      provider: 'anthropic',
      apiKey: 'anthropic-test-key',
      model: 'claude-sonnet-4-6',
      system: 'Fixed rules',
      systemContext: '',
      messages: [{ role: 'user', content: 'Question' }],
    });
    const system = body.system as Array<Record<string, unknown>>;

    expect(system).toHaveLength(1);
    expect(system[0]).toHaveProperty('cache_control', { type: 'ephemeral' });
    expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(2);
  });

  it('marks the final block when the last history message is a tool result', async () => {
    const body = await captureProviderRequest({
      provider: 'anthropic',
      apiKey: 'anthropic-test-key',
      model: 'claude-sonnet-4-6',
      system: 'Fixed rules',
      messages: [{ role: 'tool', toolCallId: 'call_1', toolName: 'users.list', result: 'done' }],
    });
    const messages = body.messages as Array<Record<string, unknown>>;

    expect(JSON.stringify(messages.at(-1))).toContain('"cache_control":{"type":"ephemeral"}');
  });

  it('preserves identical serialized fixed prefix and earlier messages when history grows', async () => {
    const fixed = {
      provider: 'anthropic' as const,
      apiKey: 'anthropic-test-key',
      model: 'claude-sonnet-4-6',
      system: 'Fixed rules',
      systemContext: 'Person context',
      tools: [{ name: 'users.list', description: 'List users', inputSchema: { type: 'object' } }],
    };
    const history = [
      { role: 'user' as const, content: 'Earlier question' },
      { role: 'assistant' as const, content: 'Earlier answer' },
    ];
    const first = await captureProviderRequest({ ...fixed, messages: history });
    const second = await captureProviderRequest({
      ...fixed,
      messages: [...history, { role: 'user', content: 'Next question' }],
    });

    expect(JSON.stringify({ tools: first.tools, system: first.system })).toBe(
      JSON.stringify({ tools: second.tools, system: second.system }),
    );
    expect(JSON.stringify((first.messages as unknown[])[0])).toBe(
      JSON.stringify((second.messages as unknown[])[0]),
    );
    expect((second.messages as unknown[]).slice(0, -1)).toHaveLength(history.length);
  });

  it('uses explicit cache markers through OpenRouter for Anthropic models', async () => {
    const body = await captureProviderRequest({
      provider: 'openrouter',
      apiKey: 'openrouter-test-key',
      model: 'anthropic/claude-sonnet-4-6',
      system: 'Fixed rules',
      systemContext: 'Person context',
      messages: [{ role: 'user', content: 'Question' }],
    });

    expect(JSON.stringify(body).match(/"cache_control"/g)).toHaveLength(2);
  });

  it('omits explicit OpenRouter cache markers for non-Anthropic models', async () => {
    const body = await captureProviderRequest({
      provider: 'openrouter',
      apiKey: 'openrouter-test-key',
      model: 'openai/gpt-4.1',
      system: 'Fixed rules',
      systemContext: 'Person context',
      messages: [{ role: 'user', content: 'Question' }],
    });

    expect(JSON.stringify(body)).not.toContain('cache_control');
    expect(JSON.stringify(body)).toContain('Fixed rules\\n\\nPerson context');
  });

  it.each([
    ['openai', 'gpt-4.1'],
    ['google', 'gemini-2.5-pro'],
  ] as const)(
    '%s receives joined instructions without explicit cache metadata',
    async (provider, model) => {
      const body = await captureProviderRequest({
        provider,
        apiKey: 'provider-test-key',
        model,
        system: 'Fixed rules',
        systemContext: 'Person context',
        messages: [{ role: 'user', content: 'Question' }],
      });

      expect(JSON.stringify(body)).not.toContain('cache_control');
      expect(JSON.stringify(body)).toContain('Fixed rules\\n\\nPerson context');
    },
  );
});
