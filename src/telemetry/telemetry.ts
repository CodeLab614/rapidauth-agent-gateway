import { createHash, randomBytes } from 'node:crypto';
import { registerTelemetry, type Telemetry } from 'ai';
import { LangfuseAPIClient } from '@langfuse/core';
import { LangfuseSpanProcessor, type LangfuseSpanProcessorParams } from '@langfuse/otel';
import { propagateAttributes, startObservation, type LangfuseSpan } from '@langfuse/tracing';
import { LangfuseVercelAiSdkIntegration } from '@langfuse/vercel-ai-sdk';
import { context, ROOT_CONTEXT, trace, type Span } from '@opentelemetry/api';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import type { IdGenerator } from '@opentelemetry/sdk-trace';

import { GATEWAY_VERSION } from '../contract';
import type { GatewayEnv } from '../env';
import type { ChatTelemetry, ReasoningEffort } from '../chat/contract';
import type { TelemetryEventsRequest, TelemetryScoreRequest } from './contract';
export { registerTelemetryShutdown } from './telemetry-shutdown';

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

// Metrics attached when one live dictation session finishes.
export interface DictationTelemetryResult {
  audioDurationSeconds: number;
  chunkCount: number;
  partialLatencyAverageMs: number;
  partialLatencyMaxMs: number;
  phraseCount: number;
  result: 'finished' | 'cancelled' | 'expired';
  text?: string;
}

// Active Langfuse trace for one live dictation session.
export interface DictationTelemetryObservation {
  finish(result: DictationTelemetryResult): void;
}

// Runtime operations needed to initialize Langfuse and create chat traces.
export interface TelemetryService {
  enabled: boolean;
  recordContent: boolean;
  beginChat(params: BeginChatTelemetryParams): ChatTelemetryObservation | undefined;
  recordEvents(params: TelemetryEventsRequest): void;
  recordScore(params: TelemetryScoreRequest): void;
  beginDictation(sessionId: string, userId: string): DictationTelemetryObservation | undefined;
  shutdown(): Promise<void>;
}

// Injectable infrastructure used by tests instead of contacting Langfuse.
export interface TelemetryDependencies {
  createProcessor(options: LangfuseSpanProcessorParams): LangfuseSpanProcessor;
  createSdk(
    processor: LangfuseSpanProcessor,
    options: TelemetrySdkOptions,
  ): Pick<NodeSDK, 'start' | 'shutdown'>;
  createIntegration(): Telemetry;
  createApiClient(options: LangfuseAPIClient.Options): LangfuseAPIClient;
  registerTelemetry(integration: Telemetry): void;
  startObservation: typeof startObservation;
  propagateAttributes: typeof propagateAttributes;
  runWithSpan<T>(span: TelemetryObservation, operation: () => T): T;
  warn(message: string): void;
  createSpanId(): string;
}

// Minimal NodeSDK options kept explicit so resource privacy stays reviewable.
export interface TelemetrySdkOptions {
  autoDetectResources: false;
  resource: NodeSDKConfiguration['resource'];
  resourceDetectors: [];
  idGenerator: TelemetryIdGenerator;
}

// ID generator that allows the single turn root to use a stable span ID.
export interface TelemetryIdGenerator extends IdGenerator {
  setNextTraceId(traceId: string): void;
  setNextSpanId(spanId: string): void;
}

// The observation payload accepted by the Langfuse 4.90 single-score endpoint.
interface SingleScorePayload {
  traceId: string;
  sessionId: string;
  name: string;
  value: number;
  dataType: 'NUMERIC';
  comment?: string;
}

// Creates IDs while reserving a requested span ID for the next synchronous observation.
function createTelemetryIdGenerator(): TelemetryIdGenerator {
  let nextTraceId: string | undefined;
  let nextSpanId: string | undefined;
  return {
    generateTraceId: () => {
      const traceId = nextTraceId ?? randomBytes(16).toString('hex');
      nextTraceId = undefined;
      return traceId;
    },
    generateSpanId: () => {
      const spanId = nextSpanId ?? randomBytes(8).toString('hex');
      nextSpanId = undefined;
      return spanId;
    },
    setNextTraceId(traceId) {
      nextTraceId = traceId;
    },
    setNextSpanId(spanId) {
      nextSpanId = spanId;
    },
  };
}

// Production implementations for telemetry startup, observation contexts and IDs.
const DEFAULT_DEPENDENCIES: TelemetryDependencies = {
  createProcessor: (options) => new LangfuseSpanProcessor(options),
  createSdk: (processor, options) => new NodeSDK({ ...options, spanProcessors: [processor] }),
  createIntegration: () => new LangfuseVercelAiSdkIntegration(),
  createApiClient: (options) => new LangfuseAPIClient(options),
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

// Derives the shared agent-turn span ID from the contract trace ID.
function deterministicTurnSpanId(turnId: string): string {
  return createHash('sha256').update(`agent-turn:${turnId}`).digest('hex').slice(0, 16);
}

// Produces attributes propagated to observations created in one turn.
function buildPropagationAttributes(params: BeginChatTelemetryParams, environment?: string) {
  const attributes = buildTurnAttributes(params);
  return { ...attributes, ...(environment ? { environment } : {}) };
}

// Returns a safe error category without exposing response text or request data.
function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { status?: unknown; statusCode?: unknown; name?: unknown };
    const status = candidate.statusCode ?? candidate.status;
    if (typeof status === 'number' && Number.isInteger(status)) return `HTTP ${status}`;
    if (
      typeof candidate.name === 'string' &&
      /^(?:Error|[A-Za-z][A-Za-z0-9]*Error)$/.test(candidate.name)
    ) {
      return candidate.name;
    }
  }
  return 'UnknownError';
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
      recordEvents: () => undefined,
      recordScore: () => undefined,
      beginDictation: () => undefined,
      shutdown: async () => undefined,
    };
  }

  const processor = dependencies.createProcessor(buildProcessorOptions(env));
  const idGenerator = createTelemetryIdGenerator();
  const sdk = dependencies.createSdk(processor, {
    autoDetectResources: false,
    resource: resourceFromAttributes({
      'service.name': 'rapidauth-agent-gateway',
      'service.version': GATEWAY_VERSION,
    }),
    resourceDetectors: [],
    idGenerator,
  });
  const apiClient = dependencies.createApiClient({
    environment: () => 'node',
    baseUrl: () => env.langfuseBaseUrl!,
    username: () => env.langfusePublicKey!,
    password: () => env.langfuseSecretKey!,
  });
  sdk.start();
  dependencies.registerTelemetry(dependencies.createIntegration());

  const turnRoots = new Map<string, LangfuseSpan>();
  const turnAttributes = new Map<string, ReturnType<typeof buildPropagationAttributes>>();
  const warnedAt = new Map<string, number>();
  const warnFailure = (operation: string, error: unknown) => {
    const code = safeErrorCode(error);
    const key = `${operation}:${code}`;
    const now = Date.now();
    if (now - (warnedAt.get(key) ?? 0) < 60_000) return;
    warnedAt.set(key, now);
    dependencies.warn(`Langfuse ${operation} failed (${code})`);
  };

  return {
    enabled: true,
    recordContent: env.telemetryRecordContent ?? false,
    recordEvents(params) {
      for (const event of params.events) {
        try {
          const commonMetadata = {
            sessionId: params.sessionId,
            userId: params.userId,
            gatewayVersion: GATEWAY_VERSION,
          };
          if (event.type === 'turn') {
            const root = turnRoots.get(params.turnId);
            if (root) {
              root.update({ metadata: { ...commonMetadata, ...event } });
              root.end();
              turnRoots.delete(params.turnId);
              turnAttributes.delete(params.turnId);
            }
            continue;
          }

          const startedAt = event.type === 'tool' ? event.startedAt : event.decidedAt;
          const name = `${event.type}:${event.actionName}`;
          const propagated = turnAttributes.get(params.turnId) ?? {
            traceName: 'agent-turn',
            sessionId: params.sessionId,
            userId: params.userId,
            tags: [`gatewayVersion:${GATEWAY_VERSION}`],
            metadata: commonMetadata,
            ...(env.langfuseEnvironment ? { environment: env.langfuseEnvironment } : {}),
          };
          const observation = dependencies.propagateAttributes(propagated, () =>
            dependencies.startObservation(
              name,
              {
                metadata: {
                  ...propagated.metadata,
                  ...commonMetadata,
                  toolCallId: event.toolCallId,
                  outcome: event.outcome,
                  ...(event.type === 'tool' ? { durationMs: event.durationMs } : {}),
                },
              },
              {
                startTime: new Date(startedAt),
                parentSpanContext: {
                  traceId: params.turnId,
                  spanId: deterministicTurnSpanId(params.turnId),
                  traceFlags: 1,
                },
              },
            ),
          );
          observation.end();
        } catch (error) {
          // Telemetry failures never affect the plugin's turn completion.
          warnFailure('events', error);
        }
      }
    },
    recordScore(params) {
      try {
        const createSingleScore = apiClient.scores.create as unknown as (
          request: SingleScorePayload,
          options: { maxRetries: number; timeoutInSeconds: number },
        ) => Promise<unknown>;
        void createSingleScore(
          {
            traceId: params.turnId,
            sessionId: params.sessionId,
            name: params.name,
            value: params.value,
            dataType: 'NUMERIC',
            ...(params.comment !== undefined ? { comment: params.comment } : {}),
          },
          { maxRetries: 0, timeoutInSeconds: 3 },
        ).catch((error: unknown) => warnFailure('scores', error));
      } catch (error) {
        // A rejected score request never affects the HTTP acknowledgement.
        warnFailure('scores', error);
      }
    },
    beginDictation(sessionId, userId) {
      try {
        const traceId = randomBytes(16).toString('hex');
        const metadata = { sessionId, userId, gatewayVersion: GATEWAY_VERSION };
        const span = dependencies.propagateAttributes(
          {
            traceName: 'dictation-session',
            sessionId,
            userId,
            tags: [`gatewayVersion:${GATEWAY_VERSION}`],
            metadata,
            ...(env.langfuseEnvironment ? { environment: env.langfuseEnvironment } : {}),
          },
          () =>
            dependencies.startObservation(
              'dictation-session',
              { metadata },
              {
                parentSpanContext: {
                  traceId,
                  spanId: dependencies.createSpanId(),
                  traceFlags: 1,
                },
              },
            ),
        );
        return {
          finish(result) {
            try {
              span.update({
                metadata: {
                  ...metadata,
                  audioDurationSeconds: result.audioDurationSeconds,
                  chunkCount: result.chunkCount,
                  partialLatencyAverageMs: result.partialLatencyAverageMs,
                  partialLatencyMaxMs: result.partialLatencyMaxMs,
                  phraseCount: result.phraseCount,
                  result: result.result,
                },
                ...(env.telemetryRecordContent && result.text !== undefined
                  ? { output: result.text }
                  : {}),
              });
              span.end();
            } catch (error) {
              warnFailure('dictation', error);
            }
          },
        };
      } catch (error) {
        warnFailure('dictation', error);
        return undefined;
      }
    },
    beginChat(params) {
      const traceId = params.telemetry.turnId;
      try {
        const rootSpanId = deterministicTurnSpanId(traceId);
        const traceAttributes = buildPropagationAttributes(params, env.langfuseEnvironment);
        turnAttributes.set(traceId, traceAttributes);
        let root = turnRoots.get(traceId);
        if (!root && params.telemetry.round === 0) {
          idGenerator.setNextTraceId(traceId);
          idGenerator.setNextSpanId(rootSpanId);
          root = context.with(ROOT_CONTEXT, () =>
            dependencies.propagateAttributes(traceAttributes, () =>
              dependencies.startObservation('agent-turn', { metadata: traceAttributes.metadata }),
            ),
          ) as LangfuseSpan;
          turnRoots.set(traceId, root);
        }
        const generationName = `chat-round-${params.telemetry.round}`;
        const generation = dependencies.propagateAttributes(traceAttributes, () => {
          const createGeneration = () =>
            dependencies.startObservation(
              generationName,
              {
                model: params.model,
                metadata: traceAttributes.metadata,
                ...(env.telemetryRecordContent ? { input: params.input } : {}),
              },
              {
                asType: 'generation',
                parentSpanContext: {
                  traceId,
                  spanId: rootSpanId,
                  traceFlags: 1,
                },
              },
            );
          return root ? dependencies.runWithSpan(root, createGeneration) : createGeneration();
        });

        return {
          run: <T>(operation: () => T): T =>
            dependencies.propagateAttributes(traceAttributes, () =>
              dependencies.runWithSpan(generation, operation),
            ),
          finish(result) {
            try {
              generation.update({
                ...(env.telemetryRecordContent && result.output !== undefined
                  ? { output: result.output }
                  : {}),
                ...(result.usageDetails ? { usageDetails: result.usageDetails } : {}),
              });
              generation.end();
            } catch (error) {
              warnFailure('chat', error);
            }
          },
        };
      } catch (error) {
        turnRoots.delete(traceId);
        turnAttributes.delete(traceId);
        warnFailure('chat', error);
        return undefined;
      }
    },
    async shutdown() {
      await processor.forceFlush();
      await sdk.shutdown();
    },
  };
}
