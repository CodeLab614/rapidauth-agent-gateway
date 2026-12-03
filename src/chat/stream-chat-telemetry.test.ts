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

  it('disables AI SDK content and records only timings without stream content by default', () => {
    const { service, observation } = makeService(false);
    const tracker = createChatStreamTelemetry(
      { telemetry, provider: 'openai', model: 'gpt-4.1', input: { messages: ['private'] } },
      service,
    );
    tracker?.recordTextDelta('private response');
    tracker?.recordToolCall({ toolCallId: 'call-1', toolName: 'lookup', input: { private: true } });
    tracker?.finish({ firstTokenMs: 7, totalMs: 12 });

    expect(tracker?.sdkTelemetry).toEqual({
      isEnabled: false,
      functionId: 'chat-round-3',
      recordInputs: false,
      recordOutputs: false,
    });
    expect(observation.finish).toHaveBeenCalledWith({ firstTokenMs: 7, totalMs: 12 });
    tracker?.finish({ firstTokenMs: 8, totalMs: 15 });
    tracker?.finish();
    expect(observation.finish).toHaveBeenNthCalledWith(2, { firstTokenMs: 8, totalMs: 15 });
    expect(observation.finish).toHaveBeenNthCalledWith(3, {});
  });

  it('records prompts, streamed text, tool inputs and provider usage when enabled', () => {
    const { service, observation } = makeService(true);
    const tracker = createChatStreamTelemetry(
      {
        telemetry,
        provider: 'anthropic',
        model: 'claude-sonnet-4-6',
        input: {
          system: 'Fixed instructions',
          systemContext: 'User context',
          messages: [{ role: 'user', content: 'question' }],
        },
      },
      service,
    );
    tracker?.recordTextDelta('answer');
    tracker?.recordToolCall({ toolCallId: 'call-1', toolName: 'lookup', input: { limit: 2 } });
    tracker?.finish({ firstTokenMs: 3, totalMs: 9 });

    expect(service.beginChat).toHaveBeenCalledWith({
      telemetry,
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      reasoningEffort: undefined,
      input: {
        system: 'Fixed instructions',
        systemContext: 'User context',
        messages: [{ role: 'user', content: 'question' }],
      },
    });
    expect(observation.finish).toHaveBeenCalledWith({
      output: {
        text: 'answer',
        toolCalls: [{ toolCallId: 'call-1', toolName: 'lookup', input: { limit: 2 } }],
      },
      firstTokenMs: 3,
      totalMs: 9,
    });
  });
});
