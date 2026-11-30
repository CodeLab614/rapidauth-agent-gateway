import { randomBytes } from 'node:crypto';
import { registerTelemetry, type Telemetry } from 'ai';
import { LangfuseSpanProcessor, type LangfuseSpanProcessorParams } from '@langfuse/otel';
import { propagateAttributes, startObservation, type LangfuseSpan } from '@langfuse/tracing';
import { LangfuseVercelAiSdkIntegration } from '@langfuse/vercel-ai-sdk';
import { context, trace, type Span } from '@opentelemetry/api';
import { NodeSDK } from '@opentelemetry/sdk-node';

import { GATEWAY_VERSION } from '../contract';
import type { GatewayEnv } from '../env';
import type { ChatTelemetry, ReasoningEffort } from '../chat/contract';

// Minimal span interface needed to record a chat generation.
export interface TelemetryObservation {
  update(attributes: Record<string, unknown>): void;
  end(): void;
  otelSpan: Span;
}

// Context required to create a Langfuse generation for one chat round.
export interface BeginChatTelemetryParams {
  telemetry: ChatTelemetry;
  provider: string;
  model: string;
  reasoningEffort?: ReasoningEffort;
  input?: unknown;
}

// Optional result data attached when a chat generation finishes.
export interface FinishChatTelemetryParams {
  output?: unknown;
  usageDetails?: Record<string, number>;
}

// Active generation wrapper used by the streaming chat implementation.
export interface ChatTelemetryObservation {
  run<T>(operation: () => T): T;
  finish(result: FinishChatTelemetryParams): void;
}

// Runtime operations needed to initialize Langfuse and create chat traces.
export interface TelemetryService {
  enabled: boolean;
  recordContent: boolean;
  beginChat(params: BeginChatTelemetryParams): ChatTelemetryObservation | undefined;
  shutdown(): Promise<void>;
}

// Process surface required to close the server on termination signals.
export interface TelemetryShutdownProcess {
  once(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  exit(code: number): void;
}

// HTTP server surface required by the shutdown signal handler.
export interface TelemetryShutdownServer {
  close(callback: (error?: Error) => void): void;
}

// Injectable infrastructure used by tests instead of contacting Langfuse.
export interface TelemetryDependencies {
  createProcessor(options: LangfuseSpanProcessorParams): LangfuseSpanProcessor;
  createSdk(processor: LangfuseSpanProcessor): Pick<NodeSDK, 'start' | 'shutdown'>;
  createIntegration(): Telemetry;
  registerTelemetry(integration: Telemetry): void;
  startObservation: typeof startObservation;
  propagateAttributes: typeof propagateAttributes;
  runWithSpan<T>(span: TelemetryObservation, operation: () => T): T;
  warn(message: string): void;
  createSpanId(): string;
}

// Production implementations for telemetry startup, observation contexts and IDs.
const DEFAULT_DEPENDENCIES: TelemetryDependencies = {
  createProcessor: (options) => new LangfuseSpanProcessor(options),
  createSdk: (processor) => new NodeSDK({ spanProcessors: [processor] }),
  createIntegration: () => new LangfuseVercelAiSdkIntegration(),
  registerTelemetry,
  startObservation,
  propagateAttributes,
  runWithSpan: (span, operation) =>
    context.with(trace.setSpan(context.active(), span.otelSpan), operation),
  warn: (message) => console.warn(message),
  createSpanId: () => randomBytes(8).toString('hex'),
};

// Langfuse credentials that must all be present to enable export.
const LANGFUSE_CREDENTIAL_ENVIRONMENT_KEYS = [
  ['LANGFUSE_BASE_URL', 'langfuseBaseUrl'],
  ['LANGFUSE_PUBLIC_KEY', 'langfusePublicKey'],
  ['LANGFUSE_SECRET_KEY', 'langfuseSecretKey'],
] as const;

// Metadata fields shared by each observation in one agent turn.
function buildTurnAttributes(params: BeginChatTelemetryParams) {
  const { telemetry } = params;
  const metadata = {
    provider: params.provider,
    model: params.model,
    ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
    pluginVersion: telemetry.pluginVersion,
    gatewayVersion: GATEWAY_VERSION,
    locale: telemetry.locale,
    round: telemetry.round,
  };

  return {
    traceName: 'agent-turn',
    sessionId: telemetry.sessionId,
    userId: telemetry.userId,
    tags: [`provider:${params.provider}`, `model:${params.model}`],
    metadata,
  };
}

// Options used by the injected Langfuse and OpenTelemetry runtime.
function buildProcessorOptions(env: Partial<GatewayEnv>): LangfuseSpanProcessorParams {
  return {
    baseUrl: env.langfuseBaseUrl,
    publicKey: env.langfusePublicKey,
    secretKey: env.langfuseSecretKey,
    environment: env.langfuseEnvironment,
  };
}

/**
 * Creates an optional Langfuse runtime. Partial credentials produce a safe
 * startup warning, while complete credentials initialize the official AI SDK 7
 * integration and Langfuse OpenTelemetry exporter.
 */
export function createTelemetryService(
  env: Partial<GatewayEnv>,
  dependencies: TelemetryDependencies = DEFAULT_DEPENDENCIES,
): TelemetryService {
  const missingCredentials = LANGFUSE_CREDENTIAL_ENVIRONMENT_KEYS.filter(
    ([, field]) => !env[field],
  );

  if (missingCredentials.length > 0) {
    const configuredCount = LANGFUSE_CREDENTIAL_ENVIRONMENT_KEYS.length - missingCredentials.length;
    if (configuredCount > 0) {
      const missingNames = missingCredentials.map(([name]) => name).join(', ');
      dependencies.warn(
        `Langfuse telemetry is disabled because configuration is incomplete; missing: ${missingNames}`,
      );
    }

    return {
      enabled: false,
      recordContent: false,
      beginChat: () => undefined,
      shutdown: async () => undefined,
    };
  }

  const processor = dependencies.createProcessor(buildProcessorOptions(env));
  const sdk = dependencies.createSdk(processor);
  sdk.start();
  dependencies.registerTelemetry(dependencies.createIntegration());

  return {
    enabled: true,
    recordContent: env.telemetryRecordContent ?? false,
    beginChat(params) {
      const traceAttributes = buildTurnAttributes(params);
      const root = dependencies.propagateAttributes(traceAttributes, () =>
        dependencies.startObservation(
          'agent-turn',
          {},
          {
            parentSpanContext: {
              traceId: params.telemetry.turnId,
              spanId: dependencies.createSpanId(),
              traceFlags: 1,
            },
          },
        ),
      ) as LangfuseSpan;
      const generationName = `chat-round-${params.telemetry.round}`;
      const generation = dependencies.runWithSpan(root, () =>
        dependencies.startObservation(
          generationName,
          {
            model: params.model,
            metadata: traceAttributes.metadata,
            ...(env.telemetryRecordContent ? { input: params.input } : {}),
          },
          { asType: 'generation' },
        ),
      );

      return {
        run: <T>(operation: () => T): T => dependencies.runWithSpan(generation, operation),
        finish(result) {
          generation.update({
            ...(env.telemetryRecordContent && result.output !== undefined
              ? { output: result.output }
              : {}),
            ...(result.usageDetails ? { usageDetails: result.usageDetails } : {}),
          });
          generation.end();
          root.end();
        },
      };
    },
    async shutdown() {
      await processor.forceFlush();
      await sdk.shutdown();
    },
  };
}

/**
 * Registers SIGTERM and SIGINT handlers that stop accepting HTTP requests,
 * flush Langfuse spans, shut down OpenTelemetry, and then exit cleanly.
 */
export function registerTelemetryShutdown(
  telemetry: TelemetryService,
  server: TelemetryShutdownServer,
  processSurface: TelemetryShutdownProcess = process,
): void {
  const shutdown = () => {
    server.close(() => {
      void telemetry
        .shutdown()
        .catch(() => undefined)
        .finally(() => processSurface.exit(0));
    });
  };

  processSurface.once('SIGTERM', shutdown);
  processSurface.once('SIGINT', shutdown);
}
