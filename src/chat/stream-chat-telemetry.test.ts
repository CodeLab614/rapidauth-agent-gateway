import { describe, expect, it, vi } from 'vitest';

import type { ChatTelemetryObservation, TelemetryService } from '../telemetry/telemetry';
import { createChatStreamTelemetry } from './stream-chat-telemetry';

const telemetry = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
  pluginVersion: '0.8.0',
  locale: 'en',
  round: 3,
};

function makeUsage(inputTokens: number | undefined, outputTokens: number | undefined) {
  return {
    inputTokens,
    outputTokens,
    inputTokenDetails: { noCacheTokens: inputTokens, cacheReadTokens: 4, cacheWriteTokens: 0 },
    outputTokenDetails: { textTokens: outputTokens, reasoningTokens: 1 },
    totalTokens:
      inputTokens !== undefined && outputTokens !== undefined
        ? inputTokens + outputTokens
        : undefined,
  };
}

function makeService(recordContent: boolean) {
  const observation: ChatTelemetryObservation = {
    run: (operation) => operation(),
    finish: vi.fn(),
  };
  const service: TelemetryService = {
    enabled: true,
    recordContent,
    beginChat: vi.fn(() => observation),
    recordEvents: vi.fn(),
    recordScore: vi.fn(),
    beginDictation: vi.fn(() => undefined),
    shutdown: vi.fn(async () => undefined),
  };

  return { service, observation };
}

describe('createChatStreamTelemetry', () => {
  it('returns no tracker when telemetry is disabled or not requested', () => {
    const { service } = makeService(false);
    expect(createChatStreamTelemetry(undefined, service)).toBeUndefined();
    expect(createChatStreamTelemetry({ telemetry, provider: 'openai', model: 'gpt-4.1' })).toBe(
      undefined,
    );
    service.enabled = false;
    expect(
      createChatStreamTelemetry({ telemetry, provider: 'openai', model: 'gpt-4.1' }, service),
    ).toBe(undefined);
    service.enabled = true;
    service.beginChat = vi.fn(() => undefined);
    expect(
      createChatStreamTelemetry({ telemetry, provider: 'openai', model: 'gpt-4.1' }, service),
    ).toBe(undefined);
  });

  it('disables AI SDK content and records usage without stream content by default', () => {
    const { service, observation } = makeService(false);
    const tracker = createChatStreamTelemetry(
      { telemetry, provider: 'openai', model: 'gpt-4.1', input: { messages: ['private'] } },
      service,
    );
    tracker?.recordTextDelta('private response');
    tracker?.recordToolCall({ toolCallId: 'call-1', toolName: 'lookup', input: { private: true } });
    tracker?.finish(makeUsage(8, 3));

    expect(tracker?.sdkTelemetry).toEqual({
      isEnabled: true,
      functionId: 'chat-round-3',
      recordInputs: false,
      recordOutputs: false,
    });
    expect(observation.finish).toHaveBeenCalledWith({
      usageDetails: { input: 8, output: 3, input_cached: 4, reasoning: 1 },
    });
    tracker?.finish({
      ...makeUsage(8, 3),
      inputTokenDetails: {
        noCacheTokens: 8,
        cacheReadTokens: undefined,
        cacheWriteTokens: undefined,
      },
      outputTokenDetails: { textTokens: 3, reasoningTokens: undefined },
    });
    tracker?.finish();
    expect(observation.finish).toHaveBeenNthCalledWith(2, {
      usageDetails: { input: 8, output: 3 },
    });
    expect(observation.finish).toHaveBeenNthCalledWith(3, {});
    tracker?.finish({
      ...makeUsage(undefined, undefined),
      inputTokenDetails: {
        noCacheTokens: undefined,
        cacheReadTokens: undefined,
        cacheWriteTokens: undefined,
      },
      outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
    });
    expect(observation.finish).toHaveBeenNthCalledWith(4, {
      usageDetails: { input: 0, output: 0 },
    });
  });

  it('records prompts, streamed text, tool inputs and provider usage when enabled', () => {
    const { service, observation } = makeService(true);
    const tracker = createChatStreamTelemetry(
      {
        telemetry,
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        input: { messages: [{ role: 'user', content: 'question' }] },
      },
      service,
    );
    tracker?.recordTextDelta('answer');
    tracker?.recordToolCall({ toolCallId: 'call-1', toolName: 'lookup', input: { limit: 2 } });
    tracker?.finish(makeUsage(5, 2));

    expect(service.beginChat).toHaveBeenCalledWith({
      telemetry,
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      reasoningEffort: undefined,
      input: { messages: [{ role: 'user', content: 'question' }] },
    });
    expect(observation.finish).toHaveBeenCalledWith({
      output: {
        text: 'answer',
        toolCalls: [{ toolCallId: 'call-1', toolName: 'lookup', input: { limit: 2 } }],
      },
      usageDetails: { input: 5, output: 2, input_cached: 4, reasoning: 1 },
    });
  });
});
