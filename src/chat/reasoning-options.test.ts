import { describe, expect, it } from 'vitest';

import { buildReasoningProviderOptions } from './reasoning-options';

describe('buildReasoningProviderOptions', () => {
  it('returns undefined when reasoningEffort is omitted or set to auto', () => {
    expect(buildReasoningProviderOptions('anthropic')).toBeUndefined();
    expect(buildReasoningProviderOptions('anthropic', 'auto')).toBeUndefined();
    expect(buildReasoningProviderOptions('openai', 'auto')).toBeUndefined();
    expect(buildReasoningProviderOptions('google', 'auto')).toBeUndefined();
    expect(buildReasoningProviderOptions('openrouter', 'auto')).toBeUndefined();
  });

  it('maps low, medium, and high to Anthropic thinking budgets', () => {
    expect(buildReasoningProviderOptions('anthropic', 'low')).toEqual({
      anthropic: { thinking: { type: 'enabled', budgetTokens: 2048 } },
    });
    expect(buildReasoningProviderOptions('anthropic', 'medium')).toEqual({
      anthropic: { thinking: { type: 'enabled', budgetTokens: 8192 } },
    });
    expect(buildReasoningProviderOptions('anthropic', 'high')).toEqual({
      anthropic: { thinking: { type: 'enabled', budgetTokens: 16384 } },
    });
  });

  it('maps low, medium, and high to OpenAI reasoningEffort', () => {
    expect(buildReasoningProviderOptions('openai', 'low')).toEqual({
      openai: { reasoningEffort: 'low' },
    });
    expect(buildReasoningProviderOptions('openai', 'medium')).toEqual({
      openai: { reasoningEffort: 'medium' },
    });
    expect(buildReasoningProviderOptions('openai', 'high')).toEqual({
      openai: { reasoningEffort: 'high' },
    });
  });

  it('maps low, medium, and high to Google thinkingConfig budgets', () => {
    expect(buildReasoningProviderOptions('google', 'low')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 1024 } },
    });
    expect(buildReasoningProviderOptions('google', 'medium')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 4096 } },
    });
    expect(buildReasoningProviderOptions('google', 'high')).toEqual({
      google: { thinkingConfig: { thinkingBudget: 8192 } },
    });
  });

  it('maps low, medium, and high to OpenRouter reasoning effort', () => {
    expect(buildReasoningProviderOptions('openrouter', 'low')).toEqual({
      openrouter: { reasoning: { effort: 'low' } },
    });
    expect(buildReasoningProviderOptions('openrouter', 'medium')).toEqual({
      openrouter: { reasoning: { effort: 'medium' } },
    });
    expect(buildReasoningProviderOptions('openrouter', 'high')).toEqual({
      openrouter: { reasoning: { effort: 'high' } },
    });
  });
});
