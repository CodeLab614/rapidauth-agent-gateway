# AGENTS.md - RapidAuth Agent Gateway

Guidelines for engineers and AI coding agents working in `rapidauth-agent-gateway`.

## Project Overview

`rapidauth-agent-gateway` is a standalone Node.js + Hono HTTP service that runs alongside `rapidauth-plugin-agent`. It owns the private decryption key for user-supplied LLM provider API keys and performs outbound provider verification and streaming inference without ever exposing decrypted keys back to RapidAuth or logs.

## HTTP Contract (v1)

### Encryption

- Algorithm: **RSA-OAEP with SHA-256** using a 2048-bit RSA private key in PEM format (`AGENT_KEYS_PRIVATE_KEY`).
- Environment values may encode newlines as literal `\n` escape sequences; the gateway normalizes them before loading the key.
- The gateway derives the corresponding public key, exports it as canonical **SPKI DER** bytes (`key.export({ type: 'spki', format: 'der' })`), and computes its lowercase 64-character **SHA-256 hex digest** as `keyFingerprint`. Using SPKI DER ensures `rapidauth-plugin-agent` and `rapidauth-agent-gateway` always compute the exact same fingerprint regardless of PEM whitespace or line endings, without exposing key material.
- Decrypted provider API keys must **never** be logged, returned in HTTP responses, or persisted to disk.

### Authentication

- Protected endpoints require `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`.
- Token verification must use a **constant-time comparison** (e.g., `crypto.timingSafeEqual`) to prevent timing attacks.

### Closed Provider Enum

Only the following providers are accepted:

- `anthropic`
- `openai`
- `google`
- `openrouter`

### Closed Error Codes

Every error response uses `{ ok: false, code, message }` with one of the following closed codes:

- `INVALID_REQUEST`
- `UNAUTHORIZED`
- `DECRYPT_FAILED`
- `INVALID_KEY`
- `PROVIDER_UNAVAILABLE`
- `AUDIO_TOO_LONG`
- `TRANSCRIPTION_UNAVAILABLE`
- `DICTATION_SESSION_NOT_FOUND`

Stack traces, internal errors, and secrets must never be exposed in error responses.

### Endpoints

- `GET /v1/health`
  - Public (no Bearer token required).
  - Response `200`: `{ ok: true, version: "0.7.0", keyFingerprint }`
- `POST /v1/keys/test`
  - Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`.
  - Request body: `{ provider, encryptedKey }` (`encryptedKey` is a base64-encoded RSA-OAEP ciphertext)
  - Success `200`: `{ ok: true, models: [{ id, name }] }`
  - Error: `{ ok: false, code, message }`
- `POST /v1/chat/stream`
  - Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`.
  - Request body: `{ provider, encryptedKey, model, system?, systemContext?, messages, tools?, telemetry? }`
    - `provider`: one of `anthropic`, `openai`, `google`, `openrouter`
    - `encryptedKey`: base64-encoded RSA-OAEP (SHA-256) ciphertext (max `4096` chars)
    - `model`: trimmed non-empty provider model ID (max `200` chars)
    - `system` (optional): fixed system instructions (max `16000` chars)
    - `systemContext` (optional): changing person- or turn-specific system context (max `16000` chars); older clients may omit it.
    - `messages`: `1..100` items discriminated by `role`:
      - `{ role: "user", content }` (`1..64000` chars)
      - `{ role: "assistant", content, toolCalls?: [{ toolCallId, toolName, input }] }` (must have non-empty `content` or at least one tool call)
      - `{ role: "tool", toolCallId, toolName, result }`
    - `tools` (optional): up to `64` uniquely named definitions `{ name, description, inputSchema }` (`name` matches `^[a-zA-Z0-9._-]+$`, max `128` chars; `description` max `2000` chars)
    - `telemetry` (optional): `{ turnId, sessionId, userId, pluginVersion, locale, round }`; `turnId` is 32 lowercase hex characters, `userId` is a lowercase SHA-256 hex digest, and `round` is a non-negative integer. Without it, the request creates no Langfuse trace.
  - Prompt order is tools, fixed `system`, `systemContext`, then conversation history. OpenAI and Google receive the two instruction fields combined with `\n\n` when both are present and no explicit cache markers.
  - Anthropic uses two ephemeral (5-minute) cache markers without an explicit TTL: the fixed system message and the last history message, regardless of whether it is `user`, `assistant`, or `tool`. Empty `systemContext` is omitted. OpenRouter uses the same markers only for `anthropic/*` models; other OpenRouter models receive no explicit markers.
  - Pre-stream JSON errors (before SSE headers are sent):
    - `400` `INVALID_REQUEST` (malformed JSON or failed schema validation)
    - `401` `UNAUTHORIZED` (missing, malformed, or invalid Bearer token)
    - `422` `DECRYPT_FAILED` (ciphertext decryption or plaintext key validation failed)
  - Streaming response `200` with headers `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, and `X-Accel-Buffering: no`.
  - SSE event types (`event: <type>\ndata: <json>\n\n`):
    - `text-delta`: `{ delta }`
    - `tool-call`: `{ toolCallId, toolName, input }`
    - `finish`: `{ finishReason: "stop" | "tool-calls" | "length" | "other", usage: { inputTokens, outputTokens, cachedInputTokens?, cacheWriteTokens?, reasoningTokens? }, timings?: { firstTokenMs, totalMs } }`
    - `error`: `{ code: "INVALID_KEY" | "PROVIDER_UNAVAILABLE", message }` (emitted mid-stream without exposing raw provider errors or secrets)
  - Reasoning levels `low`, `medium`, and `high` map to Anthropic adaptively for Opus 4.6+, Sonnet 4.6+, Haiku 5.5+, and Fable; Opus 4.5 receives `effort` without `thinking`, while earlier Opus, Sonnet, and Haiku models use token budgets. Unrecognized Claude models default to adaptive thinking with the requested `effort`, so new model releases do not receive obsolete budgets. OpenRouter keeps its `reasoning.effort` option. Changing reasoning level mid-conversation can invalidate cached Anthropic messages because reasoning parameter changes alter the cache identity.
  - Chat usage preserves AI SDK `inputTokens` as the provider-reported total and emits `cachedInputTokens` from `inputTokenDetails.cacheReadTokens` plus `cacheWriteTokens` from `inputTokenDetails.cacheWriteTokens` when available. Langfuse generation usage is priced with `input` excluding both cache buckets, `input_cached_tokens` for reads, `input_cache_creation` for writes, and `output` for generated tokens. The Rendimiento aggregate uses the Langfuse `inputTokens` metric as the total when available; the observation fallback sums `input`, `input_cached_tokens`, and `input_cache_creation`.
- `POST /v1/telemetry/events`
  - Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>` and a Zod-validated JSON body `{ turnId, sessionId, userId, events }`; `turnId` is 32 lowercase hex characters, `userId` is a lowercase SHA-256 hex digest, and the batch has at most 50 events.
  - `tool` events contain `{ type, toolCallId, actionName, startedAt, durationMs, outcome }`; `confirmation` events contain `{ type, toolCallId, actionName, outcome, decidedAt }`; `turn` events contain `{ type, totalMs, rounds, toolCalls, aborted, errorCode? }`.
  - Tool and confirmation events become named observations (`tool:<actionName>` and `confirmation:<actionName>`) on trace `turnId`. The `turn` event updates the trace summary metadata. Tool inputs and outputs are always excluded from these events, even when `AGENT_TELEMETRY_RECORD_CONTENT=true`.
  - Success: `202 { ok: true }`, including when Langfuse is disabled. Malformed JSON or failed validation returns `400 INVALID_REQUEST`.
- `POST /v1/telemetry/scores`
  - Requires Bearer authentication and accepts `{ turnId, sessionId, userId, name: "user-feedback", value: 1 | -1, comment? }`; `comment` is at most 500 characters.
  - Creates a numeric Langfuse score attached to trace `turnId`. Success is `202 { ok: true }`, including when Langfuse is disabled; malformed JSON or failed validation returns `400 INVALID_REQUEST`.
- `GET /v1/telemetry/performance?range=today|7d|30d|90d`
  - Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`. `range` defaults to `7d`; unknown values return `400 INVALID_REQUEST`.
  - Reads Langfuse v4 in read-only mode with `GET /api/public/v2/metrics` (`observations` and `scores-numeric` views), `GET /api/public/v2/observations?fields=core,basic,time,usage,model,metadata`, and `GET /api/public/v3/scores?fields=details,subject`. Each Langfuse request has a 5-second timeout. When `LANGFUSE_ENVIRONMENT` is set, all requests filter to that environment; otherwise `allEnvironments` is `true`.
  - Metrics API `p95_latency` values are already milliseconds and are returned unchanged for wait and dictation durations, including daily series.
  - Responses are cached in process memory for 60 seconds per range. The previous period has the same duration and ends at the start of the current period.
  - When Langfuse is not configured, response `200` is `{ ok: true, available: false, reason: "not_configured" }`. On query failure, response `503` is `{ ok: false, code: "PROVIDER_UNAVAILABLE", message: "Performance data is unavailable" }` without internal details.
  - Available response `200` has `{ ok: true, available: true, range, from, to, current, previous, daily, failingActions, errorReasons, reviewTurns, recentDislikeComments, allEnvironments }`. `current` and `previous` contain `turns`, `waitTimeP95Ms: number | null`, `totalTimeP95Ms: number | null`, `unansweredTurns`, `writeAttempts`, `writeFailures`, `feedbackCount`, `dislikeCount`, `dictationSessions`, `dictationPartialP95Ms: number | null`, `inputTokens`, `cachedInputTokens: number | null`, `totalCost`, `modelShare: number` (model generation duration divided by turn duration, or 0 with no turns), and `avgRounds`. Each `daily` row contains `day`, `waitTimeP95Ms: number | null`, `totalTimeP95Ms: number | null`, `unansweredTurns`, `turns`, `totalCost`, `cachedInputTokens: number | null`, `inputTokens`, `dislikeCount`, `feedbackCount`, and `dictationPartialP95Ms: number | null`. A p95 is `null` when there are no observations to calculate it.
  - Turn counts, costs and token totals come from Metrics API v2. Because that API cannot filter by arbitrary observation metadata, `totalTimeP95Ms`, `unansweredTurns`, `avgRounds`, aged unclosed-turn checks, write counts, review rows and failing-action details use cursor-paginated observations capped at 5,000 rows.
  - `failingActions` contains `{ actionName, failures, attempts }`; `errorReasons` contains `{ errorCode, count }`; `reviewTurns` contains `{ turnId, sessionId?, userId, startedAt, reason, totalMs?, rounds?, comment? }`, with `reason` in `slow | error | dislike | many_rounds`; `recentDislikeComments` contains `{ userId, comment, at }`. `reviewTurns` has at most 10 entries sorted by severity (`error`, `dislike`, `slow`, `many_rounds`) then newest first.
  - Only `agent-turn` observations with `metadata.gatewayVersion` at semver `0.6.0` or newer can count as `not_closed`; older turns do not contribute to `unansweredTurns`, `totalTimeP95Ms`, `avgRounds`, or error/not-closed review rows. `totalTimeP95Ms` uses closed turns only. Only tools marked `effect = write` count as write attempts, and failed confirmations count only when linked to such a tool by `toolCallId`. The response never includes message text, including when `AGENT_TELEMETRY_RECORD_CONTENT=true`. Explicit 👎 comments are included with their hashed `userId` for plugin-side privacy filtering.

- `POST /v1/audio/transcriptions`
  - Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`.
  - Request body: `{ audio, sampleRate: 16000, language?: "en" | "es", provider?: "openai" | "google" | "openrouter", encryptedKey?, model? }` (`provider` and `encryptedKey` come together; Anthropic is rejected because it has no STT) (`audio` is base64 little-endian signed 16-bit mono PCM, max 120 s)
  - When `language` is omitted the gateway detects `en` or `es` (one decoder pass over the first 30 s); when provided it is forced.
  - With a provider the user's own key transcribes; on any failure (or decrypt error) the gateway falls back to local Whisper, and answers `503` only if local STT is disabled too.
  - Success `200`: `{ ok: true, text, language?, engine: "openai" | "google" | "openrouter" | "local" }`. Errors: `400` `INVALID_REQUEST`, `401` `UNAUTHORIZED`, `413` `AUDIO_TOO_LONG`, `503` `TRANSCRIPTION_UNAVAILABLE`.
  - Runs local Parakeet TDT 0.6B v3 int8 with Silero VAD through `sherpa-onnx-node` by default; `AGENT_STT_ENGINE=whisper` selects the existing Whisper model (`@huggingface/transformers`).
  - `AGENT_STT_CACHE_DIR` stores local models, `AGENT_STT_WARMUP` loads the selected engine at startup, and `AGENT_STT_MAX_SESSIONS` limits live dictation sessions to an integer from 1 to 32 (default 4).
  - Download URLs and SHA-256 checksums for Parakeet and Silero are pinned in `src/stt/parakeet-models.ts`; installs use temporary files and atomic rename.
- Live dictation uses Bearer-protected `POST /v1/audio/dictation/sessions`, `/sessions/:sessionId/chunks`, `/sessions/:sessionId/finish`, and `/sessions/:sessionId/cancel` routes.
  - Start accepts `{ subject, sampleRate: 16000 }` and returns `201` with a session id, `engine: "parakeet"`, `maxSeconds: 120`, and `chunkMaxSeconds: 2`. It returns `503 TRANSCRIPTION_UNAVAILABLE` when STT is off, Whisper is selected, the model cannot load, or the session limit is full.
  - Chunks accept `{ subject, seq, audio }`, where audio is base64 PCM16 little-endian mono at 16 kHz, each chunk is at most 2 seconds, and `seq` starts at 0 and increments by one. Success returns `{ ok: true, seq, partial, finals }`; malformed or out-of-order chunks return `400 INVALID_REQUEST`, unknown/expired/wrong-subject sessions return `404 DICTATION_SESSION_NOT_FOUND`, and session audio over 120 seconds returns `413 AUDIO_TOO_LONG`.
  - Finish accepts `{ subject }` and returns `{ ok: true, finals, text }`, joining the full transcript with spaces; an unknown, expired, or mismatched session returns `404 DICTATION_SESSION_NOT_FOUND`. Cancel accepts `{ subject }` and returns `{ ok: true }`, including when no matching session exists.
  - Sessions expire 30 seconds after their last accepted chunk. `AGENT_STT_MAX_SESSIONS` (1–32, default 4) limits in-memory sessions. Decodes share the Parakeet engine queue; a provisional phrase is recalculated after it grows by at least 0.4 seconds. When Langfuse is enabled, each session has a `dictation-session` trace with SHA-256 `userId`, audio duration, chunk count, provisional-text latency average and maximum, phrase count, and `finished`, `cancelled`, or `expired` result. Audio is never stored; transcript text is recorded only when `AGENT_TELEMETRY_RECORD_CONTENT=true`.
  - Langfuse is enabled only when `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, and `LANGFUSE_SECRET_KEY` are all configured. `LANGFUSE_ENVIRONMENT` optionally labels the environment. `AGENT_TELEMETRY_RECORD_CONTENT` defaults to `false`; when enabled, chat prompts, responses and tool call content may be stored, but tool execution and confirmation events remain metadata-only.

## Code & Repository Rules

1. **Language**: All code, identifiers, comments, JSDoc, tests, and documentation must be written in clear English.
2. **Exact dependency versions**: `bunfig.toml` sets `exact = true`. Never introduce `^` or `~` version ranges in `package.json`. Keep TypeScript below `6.1` (for `typescript-eslint` compatibility) and ESLint on `9.x`.
3. **One responsibility per file**: Keep modules focused and well under 500 lines of code (excluding blank lines and comments; enforced by ESLint `max-lines`).
4. **Sibling Vitest tests**: Every executable module in `src/` (except `src/server.ts`) must have a sibling `*.test.ts` file. Coverage thresholds are 100% across lines, statements, functions, and branches.
5. **Security**: Never log or return decrypted API keys, private keys, or bearer tokens.
6. **Git workflow**: Never push directly to `main`. Work on feature branches and open pull requests.

## Commands

```bash
bun run dev           # Run gateway locally with watch mode
bun run build         # Bundle server entrypoint to dist/server.js
bun run start         # Run the built bundle with Node.js
bun run typecheck     # Run TypeScript type checking
bun run lint          # Run ESLint with zero warnings allowed
bun run format        # Format repository files with Prettier
bun run format:check  # Verify formatting without modifying files
bun run test          # Run Vitest suite
bun run test:coverage # Run Vitest with v8 coverage thresholds
bun run keys:generate # Generate RSA-2048 keypair, keyFingerprint, and bearer token for .env
```
