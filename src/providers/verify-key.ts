import type { AgentProvider } from '../contract';
import { verifyAnthropicKey } from './anthropic';
import { verifyGoogleKey } from './google';
import { verifyOpenAiKey } from './openai';
import { verifyOpenRouterKey } from './openrouter';
import type { ProviderFetchOptions, ProviderVerificationResult } from './types';

// Registry mapping each closed v1 provider identifier to its verifier implementation.
const PROVIDER_VERIFIERS: Record<
  AgentProvider,
  (apiKey: string, options?: ProviderFetchOptions) => Promise<ProviderVerificationResult>
> = {
  anthropic: verifyAnthropicKey,
  openai: verifyOpenAiKey,
  google: verifyGoogleKey,
  openrouter: verifyOpenRouterKey,
};

/**
 * Verifies a plaintext provider API key against the upstream provider API
 * and returns the normalized list of available models or a closed error code.
 */
export async function verifyProviderKey(
  provider: AgentProvider,
  apiKey: string,
  options?: ProviderFetchOptions,
): Promise<ProviderVerificationResult> {
  return PROVIDER_VERIFIERS[provider](apiKey, options);
}
