import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { createTelemetryService } from './telemetry';
import {
  makeTelemetryDependencies as makeDependencies,
  makeEnabledTelemetry,
  makeToolEvent,
} from '../testing/telemetry-fixtures';

const turn = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
  pluginVersion: '0.8.0',
  locale: 'es-MX',
  round: 2,
};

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
    const { dependencies, calls, order, generation, roundSpan, getSdkOptions, telemetry } =
      makeEnabledTelemetry({ langfuseEnvironment: 'production', telemetryRecordContent: true });

    expect(telemetry.enabled).toBe(true);
    expect(order).toEqual(['start-sdk']);
    expect(dependencies.createProcessor).toHaveBeenCalledWith({
      baseUrl: 'https://langfuse.example.test',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      environment: 'production',
    });
    expect(dependencies.registerTelemetry).toHaveBeenCalledOnce();
    expect(getSdkOptions()?.autoDetectResources).toBe(false);
    expect(getSdkOptions()?.resourceDetectors).toEqual([]);
    expect(getSdkOptions()?.resource.attributes).toEqual({
      'service.name': 'rapidauth-agent-gateway',
      'service.version': '0.7.0',
    });

    const observation = telemetry.beginChat({
      telemetry: { ...turn, round: 0 },
      provider: 'openai',
      model: 'gpt-4.1',
      reasoningEffort: 'high',
      input: { messages: [{ role: 'user', content: 'question' }] },
    });
    expect(observation).toBeDefined();
    expect(calls.map((call) => call.name)).toEqual([
      'agent-turn',
      'chat-round-0',
      'chat openai gpt-4.1',
    ]);
    expect(calls[1]?.attributes).toMatchObject({
      input: { messages: [{ role: 'user', content: 'question' }] },
      metadata: { provider: 'openai', round: 0 },
    });
    expect(calls[1]?.attributes).not.toHaveProperty('model');
    expect(calls[1]?.options).toMatchObject({ asType: 'span' });
    expect(calls[2]?.attributes).toMatchObject({ model: 'gpt-4.1' });
    expect(calls[2]?.options).toMatchObject({ asType: 'generation' });

    observation?.run(() => order.push('inside-generation'));
    observation?.finish({
      output: 'answer',
      firstTokenMs: 8,
      totalMs: 20,
      usage: {
        inputTokens: 15,
        outputTokens: 7,
        cachedInputTokens: 4,
        cacheWriteTokens: 3,
      },
    });
    expect(order).toEqual(['start-sdk', 'inside-generation', 'end-generation', 'end-round']);
    expect(generation.update).toHaveBeenCalledWith({
      output: 'answer',
      usageDetails: {
        input: 8,
        input_cached_tokens: 4,
        input_cache_creation: 3,
        output: 7,
      },
    });
    expect(roundSpan.update).toHaveBeenCalledWith({
      output: 'answer',
      metadata: expect.objectContaining({ round: 0, firstTokenMs: 8, totalMs: 20 }),
    });
    await telemetry.shutdown();
    expect(order.slice(-2)).toEqual(['flush', 'shutdown-sdk']);
  });

  it('delegates feedback scores to the configured score transport', () => {
    const { dependencies } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );

    telemetry.recordScore({ ...turn, name: 'user-feedback', value: 1 });

    expect(dependencies.fetchScore).toHaveBeenCalledOnce();
  });

  it('omits input when content recording is disabled and accepts absent optional environment', () => {
    const { dependencies, calls, generation, roundSpan, telemetry } = makeEnabledTelemetry();

    const observation = telemetry.beginChat({
      telemetry: { ...turn, round: 0 },
      provider: 'google',
      model: 'gemini-2.5-flash',
      input: { secret: 'not-recorded' },
    });
    observation?.finish({ output: 'must-not-be-recorded', firstTokenMs: 1, totalMs: 2 });
    observation?.finish({});

    expect(calls[1]?.attributes).not.toHaveProperty('input');
    expect(calls[2]?.attributes).not.toHaveProperty('input');
    expect(roundSpan.update).toHaveBeenCalledWith({
      metadata: expect.objectContaining({ round: 0, firstTokenMs: 1, totalMs: 2 }),
    });
    expect(generation.update).not.toHaveBeenCalled();
    expect(dependencies.createProcessor).toHaveBeenCalledWith({
      baseUrl: 'https://langfuse.example.test',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      environment: undefined,
    });
  });

  it('records safe tool and confirmation observations and updates the turn summary', () => {
    const { calls, rootSpan, telemetry } = makeEnabledTelemetry({
      langfuseEnvironment: 'production',
      telemetryRecordContent: true,
    });
    telemetry.beginChat({ telemetry: { ...turn, round: 0 }, provider: 'openai', model: 'gpt-4.1' });
    telemetry.recordEvents({
      ...turn,
      events: [
        makeToolEvent('call-1', 'users.list', 12, 'executed'),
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
      'agent-turn',
      'chat-round-0',
      'chat openai gpt-4.1',
      'tool:users.list',
      'confirmation:users.delete',
    ]);
    expect(calls[3]?.attributes).toEqual({
      metadata: {
        provider: 'openai',
        model: 'gpt-4.1',
        pluginVersion: '0.8.0',
        gatewayVersion: '0.7.0',
        locale: 'es-MX',
        round: 0,
        sessionId: turn.sessionId,
        userId: turn.userId,
        toolCallId: 'call-1',
        outcome: 'executed',
        durationMs: 12,
      },
    });
    expect(rootSpan.update).toHaveBeenCalledWith({
      metadata: expect.objectContaining({ totalMs: 100, rounds: 2, toolCalls: 2, aborted: false }),
    });
    telemetry.recordEvents({
      ...turn,
      events: [
        { type: 'turn', totalMs: 0, rounds: 0, toolCalls: 0, aborted: false, firstTextMs: 0 },
      ],
    });
    telemetry.recordEvents({
      ...turn,
      events: [makeToolEvent('call-3', 'late', 1, 'failed')],
    });
  });

  it('uses event durations and closes the turn with real error and effect metadata', () => {
    const { calls, rootSpan, generation, telemetry } = makeEnabledTelemetry();
    telemetry.beginChat({ telemetry: { ...turn, round: 0 }, provider: 'openai', model: 'gpt-4.1' });
    telemetry.recordEvents({
      ...turn,
      events: [
        { ...makeToolEvent('call-1', 'users.update', 250, 'failed'), effect: 'write' },
        makeToolEvent('call-2', 'users.delete', 40, 'not_allowed'),
        {
          type: 'confirmation',
          toolCallId: 'call-3',
          actionName: 'users.delete',
          outcome: 'failed',
          decidedAt: '2026-11-30T12:00:01.000Z',
        },
        { type: 'turn', totalMs: 100, rounds: 1, toolCalls: 3, aborted: true, firstTextMs: 35 },
      ],
    });

    const rootStart = calls[0]?.options as { startTime?: Date };
    expect(rootStart.startTime).toBeInstanceOf(Date);
    expect(rootSpan.end).toHaveBeenCalledWith(new Date(rootStart.startTime!.getTime() + 100));
    expect(rootSpan.update).toHaveBeenCalledWith({
      level: 'ERROR',
      metadata: expect.objectContaining({ closed: true, aborted: true, totalMs: 100 }),
    });
    expect(calls[3]?.attributes).toMatchObject({
      level: 'ERROR',
      metadata: { effect: 'write', durationMs: 250 },
    });
    expect(calls[4]?.attributes).toMatchObject({ level: 'ERROR' });
    expect(calls[5]?.attributes).toMatchObject({ level: 'ERROR' });
    const toolStart = (calls[3]?.options as { startTime: Date }).startTime;
    expect(generation.end).toHaveBeenNthCalledWith(1, new Date(toolStart.getTime() + 250));
    expect(calls[6]?.name).toBe('turn:first-text');
    const firstTextStart = (calls[0]?.options as { startTime: Date }).startTime;
    expect(calls[6]?.options).toMatchObject({
      asType: 'span',
      startTime: firstTextStart,
      parentSpanContext: expect.objectContaining({
        traceId: turn.turnId,
        spanId: createHash('sha256').update(`agent-turn:${turn.turnId}`).digest('hex').slice(0, 16),
      }),
    });
    expect(generation.end).toHaveBeenNthCalledWith(4, new Date(firstTextStart.getTime() + 35));
  });

  it('records dictation metrics and includes text only when content recording is enabled', () => {
    const { dependencies, calls, rootSpan, generation } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
        langfuseEnvironment: 'production',
      },
      dependencies,
    );
    const dictation = telemetry.beginDictation('session-id', 'b'.repeat(64));
    dictation?.partial(24);
    dictation?.finish({
      audioDurationSeconds: 3.25,
      chunkCount: 4,
      partialLatencyAverageMs: 14,
      partialLatencyMaxMs: 22,
      phraseCount: 2,
      result: 'finished',
      text: 'private transcript',
    });

    expect(calls.map(({ name }) => name)).toEqual(['dictation-session', 'dictation:partial']);
    expect(calls[1]?.attributes).toMatchObject({
      metadata: { sessionId: 'session-id', latencyMs: 24 },
    });
    const partialStart = (calls[1]?.options as { startTime: Date }).startTime;
    expect(generation.end).toHaveBeenCalledWith(new Date(partialStart.getTime() + 24));
    expect(calls[0]?.name).toBe('dictation-session');
    expect(dependencies.propagateAttributes).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session-id',
        userId: 'b'.repeat(64),
        environment: 'production',
        tags: ['gatewayVersion:0.7.0'],
      }),
      expect.any(Function),
    );
    expect(calls[0]?.attributes).toEqual({
      metadata: {
        sessionId: 'session-id',
        userId: 'b'.repeat(64),
        gatewayVersion: '0.7.0',
      },
    });
    expect(rootSpan.update).toHaveBeenCalledWith({
      metadata: {
        sessionId: 'session-id',
        userId: 'b'.repeat(64),
        gatewayVersion: '0.7.0',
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
    vi.mocked(generation.end).mockImplementationOnce(() => {
      throw new Error('partial export failed');
    });
    expect(() => dictation?.partial(2)).not.toThrow();
    expect(dependencies.warn).toHaveBeenCalledWith('Langfuse dictation failed (Error)');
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

  it('contains synchronous and asynchronous Langfuse failures across telemetry methods', async () => {
    const { dependencies, generation, rootSpan } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );
    vi.mocked(dependencies.startObservation).mockImplementationOnce(() => {
      throw new Error('chat detail');
    });
    expect(
      telemetry.beginChat({ telemetry: { ...turn, round: 0 }, provider: 'openai', model: 'gpt' }),
    ).toBeUndefined();
    vi.mocked(dependencies.startObservation).mockImplementationOnce(() => {
      throw new Error('dictation detail');
    });
    expect(telemetry.beginDictation('session-id', turn.userId)).toBeUndefined();

    rootSpan.update.mockImplementationOnce(() => {
      throw new Error('dictation update detail');
    });
    telemetry.beginDictation('session-id', turn.userId)?.finish({
      audioDurationSeconds: 1,
      chunkCount: 1,
      partialLatencyAverageMs: 1,
      partialLatencyMaxMs: 1,
      phraseCount: 1,
      result: 'cancelled',
    });
    const chat = telemetry.beginChat({
      telemetry: { ...turn, round: 0 },
      provider: 'openai',
      model: 'gpt',
    });
    generation.update.mockImplementationOnce(() => {
      throw new Error('chat update detail');
    });
    expect(() => chat?.finish({ usage: { inputTokens: 1, outputTokens: 1 } })).not.toThrow();

    telemetry.recordEvents({
      ...turn,
      turnId: 'b'.repeat(32),
      events: [
        { type: 'turn', totalMs: 0, rounds: 0, toolCalls: 0, aborted: false, firstTextMs: 0 },
      ],
    });
    vi.mocked(dependencies.startObservation)
      .mockImplementationOnce(() => {
        throw null;
      })
      .mockImplementationOnce(() => {
        throw { name: 'PrivateFailure' };
      })
      .mockImplementationOnce(() => {
        throw { statusCode: 503 };
      });
    telemetry.recordEvents({
      ...turn,
      turnId: 'b'.repeat(32),
      events: [makeToolEvent('call-1', 'users.list', 1, 'failed')],
    });
    telemetry.recordEvents({
      ...turn,
      turnId: 'b'.repeat(32),
      events: [makeToolEvent('call-2', 'users.list', 1, 'failed')],
    });
    telemetry.recordEvents({
      ...turn,
      turnId: 'b'.repeat(32),
      events: [makeToolEvent('call-3', 'users.list', 1, 'failed')],
    });

    await Promise.resolve();

    const warnings = vi
      .mocked(dependencies.warn)
      .mock.calls.map(([message]) => message)
      .join('\n');
    expect(warnings).toContain('UnknownError');
    expect(warnings).toContain('HTTP 503');
  });

  it('creates one deterministic round-zero root and parents every round and event to it', () => {
    const { dependencies, calls, getSdkOptions } = makeDependencies();
    const telemetry = createTelemetryService(
      {
        langfuseBaseUrl: 'https://langfuse.example.test',
        langfusePublicKey: 'public-key',
        langfuseSecretKey: 'secret-key',
      },
      dependencies,
    );
    const turnZero = { ...turn, round: 0 };
    const first = telemetry.beginChat({
      telemetry: turnZero,
      provider: 'openai',
      model: 'gpt-4.1',
    });
    first?.finish({});
    const second = telemetry.beginChat({
      telemetry: { ...turn, round: 1 },
      provider: 'openai',
      model: 'gpt-4.1',
    });
    second?.finish({});
    telemetry.recordEvents({
      ...turn,
      events: [makeToolEvent('call-1', 'users.list', 1, 'executed')],
    });

    const rootId = createHash('sha256')
      .update(`agent-turn:${turn.turnId}`)
      .digest('hex')
      .slice(0, 16);
    // Collects observation names for assertions independent of generated child spans.
    const names = calls.map(({ name }) => name);
    expect(names.filter((name) => name.startsWith('chat-round-'))).toHaveLength(2);
    expect(names.filter((name) => name.startsWith('chat '))).toHaveLength(2);
    expect(names).toContain('tool:users.list');
    expect(getSdkOptions()?.idGenerator.generateSpanId()).toBe(rootId);
    expect(getSdkOptions()?.idGenerator.generateTraceId()).toBe(turn.turnId);
    expect(getSdkOptions()?.idGenerator.generateSpanId()).toMatch(/^[a-f0-9]{16}$/);
    expect(getSdkOptions()?.idGenerator.generateTraceId()).toMatch(/^[a-f0-9]{32}$/);
    expect(
      calls
        .slice(1)
        .every(({ name, options }) =>
          name.startsWith('chat ')
            ? true
            : (options as { parentSpanContext?: { spanId?: string } })?.parentSpanContext
                ?.spanId === rootId,
        ),
    ).toBe(true);
    expect(dependencies.propagateAttributes).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: turn.sessionId, userId: turn.userId }),
      expect.any(Function),
    );
  });

  it('starts and shuts down the official runtime without sending spans to Langfuse', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchScore = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
    createTelemetryService({ langfusePublicKey: 'configured' });

    const telemetry = createTelemetryService({
      langfuseBaseUrl: 'https://langfuse.example.test',
      langfusePublicKey: 'public-key',
      langfuseSecretKey: 'secret-key',
      telemetryRecordContent: false,
    });
    telemetry.recordScore({ ...turn, name: 'user-feedback', value: 1 });
    const observation = telemetry.beginChat({
      telemetry: turn,
      provider: 'openai',
      model: 'gpt-4.1',
    });
    expect(observation?.run(() => 'context-preserved')).toBe('context-preserved');
    telemetry.beginDictation('session-id', turn.userId);
    await telemetry.shutdown();
    await Promise.resolve();
    expect(fetchScore).toHaveBeenCalledOnce();
    fetchScore.mockRestore();
    warning.mockRestore();
  });
});
