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

// Anthropic reasoning mode selected from the Claude model family and version.
type AnthropicReasoningMode = 'adaptive' | 'effort-only' | 'budget';

/**
 * Selects the supported Anthropic reasoning mode for a model ID. Unknown models
 * default to adaptive so future Claude releases do not receive obsolete budgets.
 */
function getAnthropicReasoningMode(modelId: string): AnthropicReasoningMode {
  if (/^claude-\d/i.test(modelId)) return 'budget';

  const match = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-(?:\d{8}|latest))?$/i.exec(
    modelId,
  );
  if (!match) return 'adaptive';

  const family = match[1]?.toLowerCase();
  const major = Number(match[2]);
  const minor = Number(match[3] ?? 0);

  if (family === 'opus') {
    if (major > 4 || (major === 4 && minor >= 6)) return 'adaptive';
    if (major === 4 && minor === 5) return 'effort-only';
    return 'budget';
  }

  if (family === 'sonnet') {
    return major > 4 || (major === 4 && minor >= 6) ? 'adaptive' : 'budget';
  }

  return major > 5 || (major === 5 && minor >= 5) ? 'adaptive' : 'budget';
}

/**
 * Returns Anthropic provider options for the selected reasoning mode and effort.
 */
function buildAnthropicReasoningOptions(
  modelId: string,
  reasoningEffort: ExplicitReasoningEffort,
): Record<string, unknown> {
  // Selected Anthropic mode for this Claude family and release.
  const mode = getAnthropicReasoningMode(modelId);
  if (mode === 'adaptive') {
    return { thinking: { type: 'adaptive' }, effort: reasoningEffort };
  }
  if (mode === 'effort-only') return { effort: reasoningEffort };

  return {
    thinking: {
      type: 'enabled',
      budgetTokens: ANTHROPIC_THINKING_BUDGET[reasoningEffort],
    },
  };
}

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
  modelId: string,
  reasoningEffort?: ReasoningEffort,
): ReasoningProviderOptions | undefined {
  if (!reasoningEffort || reasoningEffort === 'auto') {
    return undefined;
  }

  if (provider === 'anthropic') {
    return {
      anthropic: buildAnthropicReasoningOptions(modelId, reasoningEffort),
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
