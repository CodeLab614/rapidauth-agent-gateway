import { describe, expect, it } from 'vitest';

import { buildReasoningProviderOptions } from './reasoning-options';

// Claude model IDs that cover adaptive, effort-only, legacy, and future fallback rules.
const claudeModelCases = [
  { model: 'claude-opus-5-5', mode: 'adaptive' },
  { model: 'claude-sonnet-5-5', mode: 'adaptive' },
  { model: 'claude-haiku-5-5', mode: 'adaptive' },
  { model: 'claude-fable-5-2', mode: 'adaptive' },
  { model: 'claude-opus-4-7', mode: 'adaptive' },
  { model: 'claude-sonnet-4-6', mode: 'adaptive' },
  { model: 'claude-opus-4-5', mode: 'effort-only' },
  { model: 'claude-sonnet-4-5', mode: 'budget' },
  { model: 'claude-haiku-4-5', mode: 'budget' },
  { model: 'claude-3-7-sonnet-20250219', mode: 'budget' },
  { model: 'claude-3-5-haiku-20241022', mode: 'budget' },
  { model: 'claude-3-opus-20240229', mode: 'budget' },
  { model: 'claude-opus-9-0', mode: 'adaptive' },
  { model: 'claude-opus-4-6', mode: 'adaptive' },
  { model: 'claude-opus-4-20250514', mode: 'budget' },
  { model: 'claude-sonnet-4-20250514', mode: 'budget' },
  { model: 'claude-sonnet-4-5-20250929', mode: 'budget' },
  { model: 'claude-opus-4-1-20250805', mode: 'budget' },
  { model: 'claude-sonnet-4-0', mode: 'budget' },
  { model: 'claude-opus-5', mode: 'adaptive' },
  { model: 'claude-haiku-5-5-20260101', mode: 'adaptive' },
  { model: 'claude-opus-4-1', mode: 'budget' },
  { model: 'unrecognized-model', mode: 'adaptive' },
] as const;

describe('buildReasoningProviderOptions', () => {
  it('returns undefined when reasoningEffort is omitted or set to auto', () => {
    expect(buildReasoningProviderOptions('anthropic', 'claude-opus-5-5')).toBeUndefined();
    expect(buildReasoningProviderOptions('anthropic', 'claude-opus-5-5', 'auto')).toBeUndefined();
    expect(buildReasoningProviderOptions('openai', 'o4-mini', 'auto')).toBeUndefined();
    expect(buildReasoningProviderOptions('google', 'gemini-2.5-pro', 'auto')).toBeUndefined();
    expect(
      buildReasoningProviderOptions('openrouter', 'anthropic/claude-opus-5-5', 'auto'),
    ).toBeUndefined();
  });

  it.each(claudeModelCases)('$model maps all explicit levels using $mode', ({ model, mode }) => {
    // Provider budgets aligned with the three public unified effort levels.
    const levels = [
      ['low', 2048],
      ['medium', 8192],
      ['high', 16384],
    ] as const;

    for (const [effort, budgetTokens] of levels) {
      // Options generated for this model ID and requested effort.
      const options = buildReasoningProviderOptions('anthropic', model, effort);
      if (options === undefined) throw new Error('Expected model-specific options');

      // Expected provider shape for the model's supported reasoning mode.
      const expected =
        mode === 'adaptive'
          ? { thinking: { type: 'adaptive' }, effort }
          : mode === 'effort-only'
            ? { effort }
            : { thinking: { type: 'enabled', budgetTokens } };
      expect(options.anthropic).toEqual(expected);
    }
  });

  it('maps low, medium, and high to OpenAI reasoningEffort', () => {
    expect(buildReasoningProviderOptions('openai', 'gpt-4.1', 'low')).toEqual({
      openai: { reasoningEffort: 'low' },
    });
    expect(buildReasoningProviderOptions('openai', 'gpt-4.1', 'medium')).toEqual({
      openai: { reasoningEffort: 'medium' },
    });
    expect(buildReasoningProviderOptions('openai', 'gpt-4.1', 'high')).toEqual({
      openai: { reasoningEffort: 'high' },
    });
  });

  it('maps low, medium, and high to Google thinkingConfig budgets', () => {
    expect(buildReasoningProviderOptions('google', 'gemini-2.5-pro', 'low')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 1024 } },
    });
    expect(buildReasoningProviderOptions('google', 'gemini-2.5-pro', 'medium')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 4096 } },
    });
    expect(buildReasoningProviderOptions('google', 'gemini-2.5-pro', 'high')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 8192 } },
    });
  });

  it('maps low, medium, and high to OpenRouter reasoning effort', () => {
    expect(buildReasoningProviderOptions('openrouter', 'anthropic/claude-opus-5-5', 'low')).toEqual(
      {
        openrouter: { reasoning: { effort: 'low' } },
      },
    );
    expect(
      buildReasoningProviderOptions('openrouter', 'anthropic/claude-opus-5-5', 'medium'),
    ).toEqual({
      openrouter: { reasoning: { effort: 'medium' } },
    });
    expect(
      buildReasoningProviderOptions('openrouter', 'anthropic/claude-opus-5-5', 'high'),
    ).toEqual({
      openrouter: { reasoning: { effort: 'high' } },
    });
  });
});
