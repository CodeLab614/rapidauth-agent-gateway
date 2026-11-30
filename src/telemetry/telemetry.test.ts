import { describe, expect, it, vi } from 'vitest';

import {
  createTelemetryService,
  registerTelemetryShutdown,
  type TelemetryDependencies,
  type TelemetryService,
} from './telemetry';

const turn = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
  pluginVersion: '0.8.0',
  locale: 'es-MX',
  round: 2,
};

function makeDependencies() {
  const calls: Array<{ name: string; attributes: unknown; options: unknown }> = [];
  const order: string[] = [];
  const rootSpan = {
    update: vi.fn(),
    end: vi.fn(() => order.push('end-root')),
    otelSpan: {},
  };
  const generation = {
    update: vi.fn(),
    end: vi.fn(() => order.push('end-generation')),
    otelSpan: {},
  };
  const dependencies: TelemetryDependencies = {
    createProcessor: vi.fn(() => ({
      forceFlush: vi.fn(async () => order.push('flush')),
      shutdown: vi.fn(async () => order.push('shutdown-processor')),
    })) as unknown as TelemetryDependencies['createProcessor'],
    createSdk: vi.fn(() => ({
      start: vi.fn(() => {
        order.push('start-sdk');
      }),
      shutdown: vi.fn(async () => {
        order.push('shutdown-sdk');
      }),
    })) as unknown as TelemetryDependencies['createSdk'],
    createIntegration: vi.fn(() => ({})) as TelemetryDependencies['createIntegration'],
    createApiClient: vi.fn((options) => {
      options.environment();
      options.baseUrl?.();
      options.username?.();
      options.password?.();
      return { scores: { create: vi.fn(async () => undefined) } };
    }) as unknown as TelemetryDependencies['createApiClient'],
    registerTelemetry: vi.fn(),
    startObservation: vi.fn((name, attributes, options) => {
      calls.push({ name, attributes, options });
      return name === 'agent-turn' || name === 'dictation-session' ? rootSpan : generation;
    }) as unknown as TelemetryDependencies['startObservation'],
    propagateAttributes: vi.fn((_attributes, callback) =>
      callback(),
    ) as unknown as TelemetryDependencies['propagateAttributes'],
    runWithSpan: vi.fn((_span, callback) => callback()) as TelemetryDependencies['runWithSpan'],
    warn: vi.fn(),
    createSpanId: vi.fn(() => 'fedcba0987654321'),
  };

  return { dependencies, calls, order, rootSpan, generation };
}

describe('createTelemetryService', () => {
  it('stays disabled when Langfuse is absent without warning', async () => {
    const { dependencies } = makeDependencies();
    const telemetry = createTelemetryService({}, dependencies);

    expect(telemetry.enabled).toBe(false);
    expect(dependencies.warn).not.toHaveBeenCalled();
    expect(telemetry.beginChat({ telemetry: turn, provider: 'openai', model: 'gpt-4.1' })).toBe(
      undefined,
    );
    telemetry.recordEvents({ ...turn, events: [] });
    telemetry.recordScore({ ...turn, name: 'user-feedback', value: 1 });
    expect(telemetry.beginDictation('session-id', turn.userId)).toBe(undefined);
    await telemetry.shutdown();
    expect(dependencies.createSdk).not.toHaveBeenCalled();
  });

  it('warns about partial configuration without exposing configured values', () => {
    const { dependencies } = makeDependencies();
    createTelemetryService(
      { langfusePublicKey: 'secret-public-value', langfuseSecretKey: 'secret-private-value' },
      dependencies,
    );

    expect(dependencies.warn).toHaveBeenCalledOnce();
    const warning = vi.mocked(dependencies.warn).mock.calls[0]?.[0] ?? '';
    expect(warning).toContain('LANGFUSE_BASE_URL');
    expect(warning).not.toContain('secret-public-value');
    expect(warning).not.toContain('secret-private-value');
  });

  it('registers official integration, applies turn context and flushes on shutdown', async () => {
    const { dependencies, calls, order, rootSpan, generation } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
        langfuseEnvironment: 'production',
        telemetryRecordContent: true,
      },
      dependencies,
    );

    expect(telemetry.enabled).toBe(true);
    expect(order).toEqual(['start-sdk']);
    expect(dependencies.createProcessor).toHaveBeenCalledWith({
      baseUrl: 'https://langfuse.example.test',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      environment: 'production',
    });
    expect(dependencies.registerTelemetry).toHaveBeenCalledOnce();

    const observation = telemetry.beginChat({
      telemetry: turn,
      provider: 'openai',
      model: 'gpt-4.1',
      reasoningEffort: 'high',
      input: { messages: [{ role: 'user', content: 'question' }] },
    });
    expect(observation).toBeDefined();
    expect(calls.map((call) => call.name)).toEqual(['agent-turn', 'chat-round-2']);
    expect(calls[0]?.options).toEqual({
      parentSpanContext: {
        traceId: turn.turnId,
        spanId: 'fedcba0987654321',
        traceFlags: 1,
      },
    });
    expect(calls[1]?.attributes).toMatchObject({
      model: 'gpt-4.1',
      input: { messages: [{ role: 'user', content: 'question' }] },
      metadata: { provider: 'openai', round: 2 },
    });

    observation?.run(() => order.push('inside-generation'));
    observation?.finish({ output: 'answer', usageDetails: { input: 3, output: 2 } });
    expect(order).toEqual(['start-sdk', 'inside-generation', 'end-generation', 'end-root']);
    expect(generation.update).toHaveBeenCalledWith({
      output: 'answer',
      usageDetails: { input: 3, output: 2 },
    });
    expect(rootSpan.end).toHaveBeenCalledOnce();

    await telemetry.shutdown();
    expect(order.slice(-2)).toEqual(['flush', 'shutdown-sdk']);
  });

  it('omits input when content recording is disabled and accepts absent optional environment', () => {
    const { dependencies, calls, generation } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );

    const observation = telemetry.beginChat({
      telemetry: turn,
      provider: 'google',
      model: 'gemini-2.5-flash',
      input: { secret: 'not-recorded' },
    });
    observation?.finish({ output: 'must-not-be-recorded', usageDetails: { input: 1, output: 1 } });
    observation?.finish({});

    expect(calls[1]?.attributes).not.toHaveProperty('input');
    expect(calls[1]?.name).toBe('chat-round-2');
    expect(generation.update).toHaveBeenCalledWith({ usageDetails: { input: 1, output: 1 } });
    expect(generation.update).toHaveBeenLastCalledWith({});
    expect(dependencies.createProcessor).toHaveBeenCalledWith({
      baseUrl: 'https://langfuse.example.test',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      environment: undefined,
    });
  });

  it('records safe tool and confirmation observations and updates the turn summary', () => {
    const { dependencies, calls, rootSpan } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
        telemetryRecordContent: true,
      },
      dependencies,
    );
    telemetry.recordEvents({
      ...turn,
      events: [
        {
          type: 'tool',
          toolCallId: 'call-1',
          actionName: 'users.list',
          startedAt: '2026-11-30T12:00:00.000Z',
          durationMs: 12,
          outcome: 'executed',
        },
        {
          type: 'confirmation',
          toolCallId: 'call-2',
          actionName: 'users.delete',
          outcome: 'confirmed',
          decidedAt: '2026-11-30T12:00:01.000Z',
        },
        { type: 'turn', totalMs: 100, rounds: 2, toolCalls: 2, aborted: false },
      ],
    });

    expect(calls.map((call) => call.name)).toEqual([
      'tool:users.list',
      'confirmation:users.delete',
      'agent-turn',
    ]);
    expect(calls[0]?.attributes).toEqual({
      metadata: {
        sessionId: turn.sessionId,
        userId: turn.userId,
        gatewayVersion: '0.5.0',
        toolCallId: 'call-1',
        outcome: 'executed',
        durationMs: 12,
      },
    });
    expect(calls[0]?.options).toMatchObject({ startTime: new Date('2026-11-30T12:00:00.000Z') });
    expect(calls[2]?.attributes).toMatchObject({
      metadata: { totalMs: 100, rounds: 2, toolCalls: 2, aborted: false },
    });
    expect(rootSpan.end).toHaveBeenCalledOnce();
  });

  it('sends user-feedback scores through the official Langfuse API client', async () => {
    const { dependencies } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );
    telemetry.recordScore({ ...turn, name: 'user-feedback', value: -1, comment: 'Not useful' });
    await Promise.resolve();

    const client = vi.mocked(dependencies.createApiClient).mock.results[0]?.value;
    expect(client?.scores.create).toHaveBeenCalledWith(
      [
        {
          traceId: turn.turnId,
          sessionId: turn.sessionId,
          name: 'user-feedback',
          value: -1,
          dataType: 'NUMERIC',
          comment: 'Not useful',
        },
      ],
      { maxRetries: 0, timeoutInSeconds: 3 },
    );
  });

  it('records dictation metrics and includes text only when content recording is enabled', () => {
    const { dependencies, calls, rootSpan } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );
    const dictation = telemetry.beginDictation('session-id', 'b'.repeat(64));
    dictation?.finish({
      audioDurationSeconds: 3.25,
      chunkCount: 4,
      partialLatencyAverageMs: 14,
      partialLatencyMaxMs: 22,
      phraseCount: 2,
      result: 'finished',
      text: 'private transcript',
    });

    expect(calls[0]?.name).toBe('dictation-session');
    expect(calls[0]?.attributes).toEqual({
      metadata: {
        sessionId: 'session-id',
        userId: 'b'.repeat(64),
        gatewayVersion: '0.5.0',
      },
    });
    expect(rootSpan.update).toHaveBeenCalledWith({
      metadata: {
        sessionId: 'session-id',
        userId: 'b'.repeat(64),
        gatewayVersion: '0.5.0',
        audioDurationSeconds: 3.25,
        chunkCount: 4,
        partialLatencyAverageMs: 14,
        partialLatencyMaxMs: 22,
        phraseCount: 2,
        result: 'finished',
      },
    });
    expect(JSON.stringify(vi.mocked(rootSpan.update).mock.calls)).not.toContain(
      'private transcript',
    );
  });

  it('records dictation transcript text only when content recording is enabled', () => {
    const { dependencies, rootSpan } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
        telemetryRecordContent: true,
      },
      dependencies,
    );
    telemetry.beginDictation('session-id', 'b'.repeat(64))?.finish({
      audioDurationSeconds: 1,
      chunkCount: 1,
      partialLatencyAverageMs: 2,
      partialLatencyMaxMs: 2,
      phraseCount: 1,
      result: 'finished',
      text: 'transcript opted in',
    });
    expect(rootSpan.update).toHaveBeenCalledWith(
      expect.objectContaining({ output: 'transcript opted in' }),
    );
  });

  it('swallows Langfuse event and score failures', async () => {
    const { dependencies } = makeDependencies();
    vi.mocked(dependencies.startObservation).mockImplementationOnce(() => {
      throw new Error('private exporter detail');
    });
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );
    expect(() =>
      telemetry.recordEvents({
        ...turn,
        events: [
          {
            type: 'tool',
            toolCallId: 'call-1',
            actionName: 'users.list',
            startedAt: '2026-11-30T12:00:00.000Z',
            durationMs: 12,
            outcome: 'executed',
          },
        ],
      }),
    ).not.toThrow();
    const client = vi.mocked(dependencies.createApiClient).mock.results[0]?.value;
    vi.mocked(client!.scores.create).mockRejectedValueOnce(new Error('private HTTP detail'));
    expect(() => telemetry.recordScore({ ...turn, name: 'user-feedback', value: 1 })).not.toThrow();
    await Promise.resolve();
  });

  it('starts and shuts down the official runtime without sending spans to Langfuse', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const partial = createTelemetryService({ langfusePublicKey: 'configured' });
    expect(partial.enabled).toBe(false);
    expect(warning).toHaveBeenCalledOnce();

    const telemetry = createTelemetryService({
      langfuseBaseUrl: 'https://langfuse.example.test',
      langfusePublicKey: 'public-key',
      langfuseSecretKey: 'secret-key',
      telemetryRecordContent: false,
    });
    const observation = telemetry.beginChat({
      telemetry: turn,
      provider: 'openai',
      model: 'gpt-4.1',
    });

    expect(observation?.run(() => 'context-preserved')).toBe('context-preserved');
    await telemetry.shutdown();
    warning.mockRestore();
  });
});

describe('registerTelemetryShutdown', () => {
  it('closes the HTTP server before flushing telemetry and exiting', async () => {
    const handlers = new Map<string, () => void>();
    const processSurface = {
      once: vi.fn((signal: 'SIGTERM' | 'SIGINT', listener: () => void) => {
        handlers.set(signal, listener);
      }),
      exit: vi.fn(),
    };
    let closeCallback: (() => void) | undefined;
    const server = {
      close: vi.fn((callback: () => void) => {
        closeCallback = callback;
      }),
    };
    const telemetry: TelemetryService = {
      enabled: true,
      recordContent: false,
      beginChat: vi.fn(() => undefined),
      recordEvents: vi.fn(),
      recordScore: vi.fn(),
      beginDictation: vi.fn(() => undefined),
      shutdown: vi.fn(async () => undefined),
    };

    registerTelemetryShutdown(telemetry, server, processSurface);
    expect(processSurface.once).toHaveBeenCalledTimes(2);
    handlers.get('SIGTERM')?.();
    expect(server.close).toHaveBeenCalledOnce();
    expect(telemetry.shutdown).not.toHaveBeenCalled();
    closeCallback?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(telemetry.shutdown).toHaveBeenCalledOnce();
    expect(processSurface.exit).toHaveBeenCalledWith(0);
  });

  it('exits after telemetry shutdown fails', async () => {
    const handlers = new Map<string, () => void>();
    const processSurface = {
      once: vi.fn((signal: 'SIGTERM' | 'SIGINT', listener: () => void) => {
        handlers.set(signal, listener);
      }),
      exit: vi.fn(),
    };
    const server = { close: vi.fn((callback: () => void) => callback()) };
    const telemetry: TelemetryService = {
      enabled: true,
      recordContent: false,
      beginChat: vi.fn(() => undefined),
      recordEvents: vi.fn(),
      recordScore: vi.fn(),
      beginDictation: vi.fn(() => undefined),
      shutdown: vi.fn(async () => {
        throw new Error('sanitized failure');
      }),
    };

    registerTelemetryShutdown(telemetry, server, processSurface);
    handlers.get('SIGINT')?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(processSurface.exit).toHaveBeenCalledWith(0);
  });
});
