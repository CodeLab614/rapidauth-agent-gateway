import { vi } from 'vitest';

import type { TelemetryEventsRequest } from '../telemetry/contract';
import { createTelemetryService } from '../telemetry/telemetry';
import type {
  ChatTelemetryObservation,
  TelemetryDependencies,
  TelemetryService,
} from '../telemetry/telemetry';
import type { GatewayEnv } from '../env';

// Builds a content-free tool event with explicit behavior fields for test cases.
export function makeToolEvent(
  toolCallId: string,
  actionName: string,
  durationMs: number,
  outcome: Extract<TelemetryEventsRequest['events'][number], { type: 'tool' }>['outcome'],
): Extract<TelemetryEventsRequest['events'][number], { type: 'tool' }> {
  return {
    type: 'tool',
    toolCallId,
    actionName,
    startedAt: '2026-11-30T12:00:00.000Z',
    durationMs,
    outcome,
  };
}

// Builds observable Langfuse and OpenTelemetry doubles for telemetry tests.
export function makeTelemetryDependencies() {
  const calls: Array<{ name: string; attributes: unknown; options: unknown }> = [];
  const order: string[] = [];
  let sdkOptions: Parameters<TelemetryDependencies['createSdk']>[1] | undefined;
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
  // Models the gateway's chat-round span separately from its generation child.
  const roundSpan = {
    update: vi.fn(),
    end: vi.fn(() => order.push('end-round')),
    otelSpan: {},
  };
  const dependencies: TelemetryDependencies = {
    createProcessor: vi.fn(() => ({
      forceFlush: vi.fn(async () => order.push('flush')),
    })) as unknown as TelemetryDependencies['createProcessor'],
    createSdk: vi.fn((_processor, options) => {
      sdkOptions = options;
      return {
        start: vi.fn(() => {
          order.push('start-sdk');
        }),
        shutdown: vi.fn(async () => {
          order.push('shutdown-sdk');
        }),
      };
    }) as unknown as TelemetryDependencies['createSdk'],
    createIntegration: vi.fn(() => ({})) as TelemetryDependencies['createIntegration'],
    fetchScore: vi.fn(async () => new Response(null, { status: 200 })),
    registerTelemetry: vi.fn(),
    startObservation: vi.fn((name, attributes, options) => {
      calls.push({ name, attributes, options });
      if (name === 'agent-turn' || name === 'dictation-session') return rootSpan;
      return name.startsWith('chat-round-') ? roundSpan : generation;
    }) as unknown as TelemetryDependencies['startObservation'],
    propagateAttributes: vi.fn((_attributes, callback) =>
      callback(),
    ) as unknown as TelemetryDependencies['propagateAttributes'],
    runWithSpan: vi.fn((_span, callback) =>
      callback(),
    ) as unknown as TelemetryDependencies['runWithSpan'],
    warn: vi.fn(),
    createSpanId: vi.fn(() => 'fedcba0987654321'),
  };

  return {
    dependencies,
    calls,
    order,
    rootSpan,
    generation,
    roundSpan,
    getSdkOptions: () => sdkOptions,
  };
}

/** Builds a configured telemetry service with local Langfuse doubles. */
export function makeEnabledTelemetry(overrides: Partial<GatewayEnv> = {}) {
  const fixture = makeTelemetryDependencies();
  const telemetry = createTelemetryService(
    {
      langfuseBaseUrl: 'https://langfuse.example.test',
      langfusePublicKey: 'public-key',
      langfuseSecretKey: 'secret-key',
      ...overrides,
    },
    fixture.dependencies,
  );
  return { ...fixture, telemetry };
}

// Builds a minimal enabled telemetry service for streamed chat tests.
export function makeChatTelemetryService() {
  const observation: ChatTelemetryObservation = {
    run: (operation) => operation(),
    finish: vi.fn(),
  };
  const service: TelemetryService = {
    enabled: true,
    recordContent: false,
    beginChat: vi.fn(() => observation),
    recordEvents: vi.fn(),
    recordScore: vi.fn(),
    beginDictation: () => undefined,
    shutdown: async () => undefined,
  };
  return { observation, service };
}
