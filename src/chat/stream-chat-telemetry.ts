import type { TelemetryOptions } from 'ai';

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
  finish(timings?: { firstTokenMs: number; totalMs: number }): void;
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
      isEnabled: false,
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
    finish(timings) {
      observation.finish({
        ...(recordContent ? { output: { text: outputText, toolCalls: outputToolCalls } } : {}),
        ...(timings ?? {}),
      });
    },
  };
}
