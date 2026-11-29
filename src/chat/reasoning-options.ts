import type { AgentProvider } from '../contract';
import type { ReasoningEffort } from './contract';

// Explicit non-auto reasoning effort level mapped to provider-specific options.
type ExplicitReasoningEffort = Exclude<ReasoningEffort, 'auto'>;

// Thinking token budgets mapped to unified effort levels for Anthropic models.
const ANTHROPIC_THINKING_BUDGET: Record<ExplicitReasoningEffort, number> = {
  low: 2048,
  medium: 8192,
  high: 16384,
};

// Thinking token budgets mapped to unified effort levels for Google Gemini models.
const GOOGLE_THINKING_BUDGET: Record<ExplicitReasoningEffort, number> = {
  low: 1024,
  medium: 4096,
  high: 8192,
};

// Provider-specific options structure accepted by Vercel AI SDK `streamText`.
export type ReasoningProviderOptions = Record<string, Record<string, unknown>>;

/**
 * Translates a unified reasoning effort level into the native providerOptions
 * expected by each supported AI SDK provider. Returns `undefined` for `auto`
 * or omitted effort so the provider's own default behavior applies.
 */
export function buildReasoningProviderOptions(
  provider: AgentProvider,
  reasoningEffort?: ReasoningEffort,
): ReasoningProviderOptions | undefined {
  if (!reasoningEffort || reasoningEffort === 'auto') {
    return undefined;
  }

  if (provider === 'anthropic') {
    return {
      anthropic: {
        thinking: {
          type: 'enabled',
          budgetTokens: ANTHROPIC_THINKING_BUDGET[reasoningEffort],
        },
      },
    };
  }

  if (provider === 'openai') {
    return {
      openai: {
        reasoningEffort,
      },
    };
  }

  if (provider === 'google') {
    return {
      google: {
        thinkingConfig: {
          thinkingBudget: GOOGLE_THINKING_BUDGET[reasoningEffort],
        },
      },
    };
  }

  return {
    openrouter: {
      reasoning: {
        effort: reasoningEffort,
      },
    },
  };
}
