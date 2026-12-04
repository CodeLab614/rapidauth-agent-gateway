import { describe, expect, it, vi } from 'vitest';
import type { LangfuseGeneration, LangfuseSpan } from '@langfuse/tracing';

import { makeTelemetryDependencies } from '../testing/telemetry-fixtures';
import {
  createLangfuseUsageDetails,
  endLangfuseChatGeneration,
  startLangfuseChatGeneration,
  updateLangfuseChatGeneration,
} from './langfuse-usage';

describe('Langfuse usage details', () => {
  it('updates a generation with priced usage and permitted output', () => {
    // Represents a generation created by the chat telemetry helper.
    const generation = { update: vi.fn() } as unknown as LangfuseGeneration;

    updateLangfuseChatGeneration(
      generation,
      {
        output: 'answer',
        usage: {
          inputTokens: 15,
          outputTokens: 7,
          cachedInputTokens: 4,
          cacheWriteTokens: 3,
        },
      },
      true,
    );

    expect(generation.update).toHaveBeenCalledWith({
      output: 'answer',
      usageDetails: {
        input: 8,
        input_cached_tokens: 4,
        input_cache_creation: 3,
        output: 7,
      },
    });
  });

  it('omits output when content recording is disabled and skips missing usage', () => {
    // Keeps prompt and response content out of telemetry while accepting missing usage.
    const generation = { update: vi.fn() } as unknown as LangfuseGeneration;

    updateLangfuseChatGeneration(generation, { output: 'private answer' }, false);
    updateLangfuseChatGeneration(
      generation,
      {
        output: 'private answer',
        usage: {
          inputTokens: 15,
          outputTokens: 7,
        },
      },
      false,
    );

    expect(generation.update).toHaveBeenCalledOnce();
    expect(generation.update).toHaveBeenCalledWith({ usageDetails: { input: 15, output: 7 } });
  });

  it('closes the generation and chat-round observations', () => {
    // Supplies a local generation double for the observation lifecycle.
    const generation = { end: vi.fn() } as unknown as LangfuseGeneration;
    // Supplies a local span double for the parent observation lifecycle.
    const observation = { end: vi.fn() } as unknown as LangfuseSpan;

    endLangfuseChatGeneration(generation, observation);

    expect(generation.end).toHaveBeenCalledOnce();
    expect(observation.end).toHaveBeenCalledOnce();
  });

  it('starts a generation observation with model, parent, and optional recorded input', () => {
    // Builds deterministic Langfuse doubles without opening a real connection.
    const { dependencies, calls, roundSpan } = makeTelemetryDependencies();
    // Supplies the parent chat-round observation used by the generation helper.
    const parentObservation = roundSpan as unknown as Parameters<
      typeof startLangfuseChatGeneration
    >[0]['parentObservation'];

    startLangfuseChatGeneration({
      startObservation: dependencies.startObservation,
      runWithSpan: dependencies.runWithSpan,
      parentObservation,
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      metadata: { round: 2 },
      input: { prompt: 'private content' },
      recordContent: true,
    });

    expect(calls[0]).toEqual({
      name: 'chat anthropic claude-sonnet-4-6',
      attributes: {
        model: 'claude-sonnet-4-6',
        metadata: { round: 2 },
        input: { prompt: 'private content' },
      },
      options: { asType: 'generation' },
    });
    expect(dependencies.runWithSpan).toHaveBeenCalledWith(parentObservation, expect.any(Function));
  });

  it('splits uncached input, cache reads, cache creation, and output', () => {
    // Represents the complete usage shape returned by AI SDK providers with prompt caching.
    const usage = {
      inputTokens: 15,
      outputTokens: 7,
      cachedInputTokens: 4,
      cacheWriteTokens: 3,
    };

    expect(createLangfuseUsageDetails(usage)).toEqual({
      input: 8,
      input_cached_tokens: 4,
      input_cache_creation: 3,
      output: 7,
    });
  });

  it('uses all input tokens as uncached when cache details are absent', () => {
    // Represents older providers or responses that do not report cache token detail.
    const usage = { inputTokens: 15, outputTokens: 7 };

    expect(createLangfuseUsageDetails(usage)).toEqual({ input: 15, output: 7 });
  });

  it('never reports negative uncached input when provider details exceed the total', () => {
    // Guards Langfuse usage details when a provider returns inconsistent token categories.
    const usage = { inputTokens: 4, outputTokens: 1, cachedInputTokens: 3, cacheWriteTokens: 3 };

    expect(createLangfuseUsageDetails(usage).input).toBe(0);
  });
});
