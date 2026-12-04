import type { ModelMessage } from 'ai';

import type { AgentProvider } from '../contract';

// Anthropic cache points expire after five minutes when no TTL is specified.
const EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' } as const;

// Provider-specific option namespace used for explicit prompt cache points.
type CacheProvider = 'anthropic' | 'openrouter';

// Result passed to streamText after instructions and conversation history are ordered.
export interface PromptLayout {
  system?: string;
  messages: ModelMessage[];
}

// Resolves the provider-specific option key for a model that supports explicit cache points.
function getCacheProvider(provider: AgentProvider, model: string): CacheProvider | undefined {
  if (provider === 'anthropic') return 'anthropic';
  if (provider === 'openrouter' && model.startsWith('anthropic/')) return 'openrouter';
  return undefined;
}

// Adds an ephemeral cache marker at message level for the selected provider.
function withCacheControl(message: ModelMessage, cacheProvider: CacheProvider): ModelMessage {
  return {
    ...message,
    providerOptions: {
      [cacheProvider]: { cacheControl: EPHEMERAL_CACHE_CONTROL },
    },
  };
}

// Combines fixed and changing instructions for providers that use automatic prefix caching.
function combineSystemInstructions(system?: string, systemContext?: string): string | undefined {
  if (system && systemContext) return `${system}\n\n${systemContext}`;
  return system || systemContext || undefined;
}

/**
 * Builds the stable tools/system/context/history prompt order and provider cache points.
 */
export function buildPrompt(
  provider: AgentProvider,
  model: string,
  system: string | undefined,
  systemContext: string | undefined,
  history: ModelMessage[],
): PromptLayout {
  const cacheProvider = getCacheProvider(provider, model);
  if (!cacheProvider) {
    return { system: combineSystemInstructions(system, systemContext), messages: history };
  }

  const messages: ModelMessage[] = [];
  if (system) messages.push(withCacheControl({ role: 'system', content: system }, cacheProvider));
  if (systemContext) messages.push({ role: 'system', content: systemContext });
  messages.push(...history);

  const lastIndex = messages.length - 1;
  if (lastIndex >= 0) messages[lastIndex] = withCacheControl(messages[lastIndex]!, cacheProvider);

  return { messages };
}
