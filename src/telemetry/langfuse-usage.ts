import type { ChatUsage } from '../chat/contract';
import type { TelemetryDependencies, TelemetryObservation } from './telemetry';
import type { FinishChatTelemetryParams } from './telemetry';
import type { LangfuseGeneration, LangfuseSpan } from '@langfuse/tracing';

// Describes the Langfuse context needed to start one model generation.
export interface LangfuseChatGenerationParams {
  startObservation: TelemetryDependencies['startObservation'];
  runWithSpan: TelemetryDependencies['runWithSpan'];
  parentObservation: TelemetryObservation;
  provider: string;
  model: string;
  metadata: Record<string, unknown>;
  input?: unknown;
  recordContent: boolean;
}

/** Starts the priced Langfuse generation as a child of the chat-round observation. */
export function startLangfuseChatGeneration(params: LangfuseChatGenerationParams) {
  return params.runWithSpan(params.parentObservation, () =>
    params.startObservation(
      `chat ${params.provider} ${params.model}`,
      {
        model: params.model,
        metadata: params.metadata,
        ...(params.recordContent ? { input: params.input } : {}),
      },
      { asType: 'generation' },
    ),
  );
}

/** Ends a priced chat generation and its containing chat-round observation. */
export function endLangfuseChatGeneration(
  generation: LangfuseGeneration,
  observation: LangfuseSpan,
): void {
  generation.end();
  observation.end();
}

/** Updates a generation with privacy-aware output and normalized token usage. */
export function updateLangfuseChatGeneration(
  generation: LangfuseGeneration,
  result: FinishChatTelemetryParams,
  recordContent: boolean,
): void {
  if (!result.usage) return;
  generation.update({
    ...(recordContent && result.output !== undefined ? { output: result.output } : {}),
    usageDetails: createLangfuseUsageDetails(result.usage),
  });
}

/** Returns Langfuse usage buckets with cache reads and writes separated from uncached input. */
export function createLangfuseUsageDetails(usage: ChatUsage): Record<string, number> {
  return {
    input: Math.max(
      0,
      usage.inputTokens - (usage.cachedInputTokens ?? 0) - (usage.cacheWriteTokens ?? 0),
    ),
    ...(usage.cachedInputTokens !== undefined
      ? { input_cached_tokens: usage.cachedInputTokens }
      : {}),
    ...(usage.cacheWriteTokens !== undefined
      ? { input_cache_creation: usage.cacheWriteTokens }
      : {}),
    output: usage.outputTokens,
  };
}
