import type { LanguageModelUsage, TelemetryOptions } from 'ai';

import type { AgentProvider } from '../contract';
import type { ChatTelemetry, ReasoningEffort } from './contract';
import type { ChatTelemetryObservation, TelemetryService } from '../telemetry/telemetry';

// Inputs needed to create telemetry for one streamed model round.
export interface ChatStreamTelemetryParams {
  telemetry?: ChatTelemetry;
  provider: AgentProvider;
  model: string;
  reasoningEffort?: ReasoningEffort;
  input?: unknown;
}

// Model-generated tool call content captured only when recording is enabled.
export interface RecordedToolCall {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

// Telemetry operations attached to a running stream.
export interface ChatStreamTelemetry {
  observation: ChatTelemetryObservation;
  sdkTelemetry: TelemetryOptions;
  recordTextDelta(delta: string): void;
  recordToolCall(toolCall: RecordedToolCall): void;
  finish(usage?: LanguageModelUsage): void;
}

/**
 * Creates Langfuse tracking helpers for a chat stream and opts out of AI SDK
 * prompt and response recording so only the gateway's content policy applies.
 */
export function createChatStreamTelemetry(
  params: ChatStreamTelemetryParams | undefined,
  telemetryService?: TelemetryService,
): ChatStreamTelemetry | undefined {
  if (!params?.telemetry || !telemetryService?.enabled) return undefined;

  const observation = telemetryService.beginChat({
    telemetry: params.telemetry,
    provider: params.provider,
    model: params.model,
    reasoningEffort: params.reasoningEffort,
    input: params.input,
  });
  if (!observation) return undefined;

  let outputText = '';
  const outputToolCalls: RecordedToolCall[] = [];
  const recordContent = telemetryService.recordContent;

  return {
    observation,
    sdkTelemetry: {
      isEnabled: true,
      functionId: `chat-round-${params.telemetry.round}`,
      recordInputs: false,
      recordOutputs: false,
    },
    recordTextDelta(delta) {
      if (recordContent) outputText += delta;
    },
    recordToolCall(toolCall) {
      if (recordContent) outputToolCalls.push(toolCall);
    },
    finish(usage) {
      observation.finish({
        ...(recordContent ? { output: { text: outputText, toolCalls: outputToolCalls } } : {}),
        ...(usage
          ? {
              usageDetails: {
                input: usage.inputTokens ?? 0,
                output: usage.outputTokens ?? 0,
                ...(usage.inputTokenDetails.cacheReadTokens !== undefined
                  ? { input_cached: usage.inputTokenDetails.cacheReadTokens }
                  : {}),
                ...(usage.outputTokenDetails.reasoningTokens !== undefined
                  ? { reasoning: usage.outputTokenDetails.reasoningTokens }
                  : {}),
              },
            }
          : {}),
      });
    },
  };
}
