# RapidAuth Agent Gateway

## v0.7.0

This release separates fixed system instructions from per-person or per-turn `systemContext`, adds Anthropic prompt-cache markers at the fixed-system and last-history-message boundaries, and supports adaptive reasoning for newer Claude models. Chat usage reports cache-read and cache-write token counts. Langfuse receives uncached input, cached input, and cache creation as separate usage buckets so cache reads and writes use their configured prices. Rendimiento uses Langfuse's `inputTokens` metric as the total prompt-token count; only its observation fallback sums the `input`, `input_cached_tokens`, and `input_cache_creation` buckets.

Standalone Node.js + Hono HTTP service that runs alongside `rapidauth-plugin-agent` to isolate private key decryption and outbound LLM provider requests from your RapidAuth web application and database.

## Why a Separate Gateway?

In RapidAuth, users bring their own LLM provider API keys (Anthropic, OpenAI, Google, OpenRouter). Keeping decryption in a dedicated gateway process gives you a clean security boundary:

- **Asymmetric key isolation**: RapidAuth holds only `AGENT_KEYS_PUBLIC_KEY` and encrypts user API keys with RSA-OAEP (SHA-256) before saving ciphertext to the database.
- **Private key never touches the web app or database**: `AGENT_KEYS_PRIVATE_KEY` lives exclusively in `rapidauth-agent-gateway`. Compromising the database or web app alone cannot decrypt stored provider keys.
- **No plaintext key exposure**: The gateway decrypts a key in memory only for the duration of an outbound provider request and never logs, persists, or returns decrypted API keys in HTTP responses.

## Quick Start (Local Development)

### Prerequisites

- [Bun](https://bun.sh/) `1.x` (development, build, scripts, and tests)
- [Node.js](https://nodejs.org/) `24` LTS (production runtime)

### 1. Install Dependencies

```bash
bun install
```

### 2. Generate Key Material

Generate a fresh 2048-bit RSA keypair, its canonical `keyFingerprint`, and a 32-byte random shared bearer token:

```bash
bun run keys:generate
```

The command prints ready-to-copy `.env` blocks for both `rapidauth-agent-gateway` and RapidAuth / `rapidauth-plugin-agent`.

### 3. Configure `.env`

Copy the example environment file and populate it with the gateway block generated above:

```bash
cp .env.example .env
```

```env
PORT=4100
AGENT_GATEWAY_TOKEN="<generated-64-char-hex-token>"
AGENT_KEYS_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
```

### 4. Start the Gateway

```bash
bun run dev
```

Verify the service is running:

```bash
curl http://127.0.0.1:4100/v1/health
```

Expected response:

```json
{
  "ok": true,
  "version": "0.7.0",
  "keyFingerprint": "64-character-lowercase-sha256-hex-digest"
}
```

## Environment Variables

### Gateway (`rapidauth-agent-gateway`)

| Variable                         | Required | Default                        | Description                                                                                                                                      |
| -------------------------------- | -------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AGENT_GATEWAY_TOKEN`            | Yes      | —                              | Shared bearer token used to authenticate requests from RapidAuth. Must be at least 16 characters after trimming (generate with `keys:generate`). |
| `AGENT_KEYS_PRIVATE_KEY`         | Yes      | —                              | 2048-bit RSA private key in PEM format (`PKCS#8` or `PKCS#1`). Single-line `.env` values with literal `\n` escapes are normalized automatically. |
| `PORT`                           | No       | `4100`                         | TCP port the HTTP server listens on. Must be an integer between `1` and `65535`.                                                                 |
| `AGENT_STT_ENABLED`              | No       | `true`                         | Enables local speech-to-text on `POST /v1/audio/transcriptions`. When `false` the endpoint answers `503 TRANSCRIPTION_UNAVAILABLE`.              |
| `AGENT_STT_ENGINE`               | No       | `parakeet`                     | Local engine: `parakeet` (NVIDIA Parakeet TDT 0.6B v3 int8 with Silero VAD) or `whisper` (Transformers.js).                                      |
| `AGENT_STT_MAX_SESSIONS`         | No       | `4`                            | Maximum concurrent live dictation sessions, from `1` to `32`.                                                                                    |
| `AGENT_STT_MODEL`                | No       | `onnx-community/whisper-small` | Hugging Face ONNX Whisper model used only when `AGENT_STT_ENGINE=whisper`.                                                                       |
| `AGENT_STT_CACHE_DIR`            | No       | `.cache/stt-models`            | Directory where Parakeet, Silero VAD, and Whisper models are cached (a volume in Docker Compose).                                                |
| `AGENT_STT_OPENAI_MODEL`         | No       | `gpt-4o-mini-transcribe`       | Audio transcription model used with the user's OpenAI key for dictation.                                                                         |
| `AGENT_STT_GOOGLE_MODEL`         | No       | `gemini-2.5-flash`             | Gemini model used with the user's Google key for dictation (unless the request names a `gemini*` model).                                         |
| `AGENT_STT_WARMUP`               | No       | `false`                        | When `true`, starts loading the model at boot (non-blocking) instead of on the first dictation request.                                          |
| `LANGFUSE_BASE_URL`              | No       | —                              | Langfuse base URL, for example `http://127.0.0.1:3000` for the official self-hosted Compose deployment.                                          |
| `LANGFUSE_PUBLIC_KEY`            | No       | —                              | Langfuse project public key. Configure with the matching secret key and base URL to enable telemetry.                                            |
| `LANGFUSE_SECRET_KEY`            | No       | —                              | Langfuse project secret key. Never send Langfuse credentials to the plugin.                                                                      |
| `LANGFUSE_ENVIRONMENT`           | No       | —                              | Optional Langfuse environment label, such as `preview` or `production`.                                                                          |
| `AGENT_TELEMETRY_RECORD_CONTENT` | No       | `false`                        | When enabled, records chat prompts, responses, tool calls, and dictation transcripts. Tool and confirmation events remain metadata-only.         |

### Companion Variables in RapidAuth (`rapidauth-plugin-agent`)

Configure these matching values in your RapidAuth application:

| Variable                | Required | Description                                                                                                                 |
| ----------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_GATEWAY_URL`     | Yes      | Base URL of the gateway (for example `https://gateway.example.com` in production, or `http://localhost:4100` locally).      |
| `AGENT_GATEWAY_TOKEN`   | Yes      | Must match the gateway's `AGENT_GATEWAY_TOKEN` exactly.                                                                     |
| `AGENT_KEYS_PUBLIC_KEY` | Yes      | Matching RSA public key in PEM format (SPKI). Used by RapidAuth to encrypt provider keys and verify `keyFingerprint` match. |

## Telemetry with Langfuse

The gateway is the only service that sends telemetry to Langfuse and holds the Langfuse project credentials. Telemetry is optional: the gateway returns the same chat and telemetry endpoint responses when Langfuse is off.

### Run the official Langfuse Docker Compose stack

For a local self-hosted instance, use Langfuse's [official Docker Compose deployment](https://langfuse.com/self-hosting/deployment/docker-compose) and its [official Compose file](https://github.com/langfuse/langfuse/blob/main/docker-compose.yml):

```bash
git clone --depth=1 https://github.com/langfuse/langfuse.git
cd langfuse
```

Replace every `CHANGEME` placeholder in the official Compose file with your own strong secrets. Generate fresh values instead of using the example defaults; for example, use `openssl rand -hex 32` for `SALT`, `NEXTAUTH_SECRET`, and `ENCRYPTION_KEY`, and unique passwords for the database, Redis, ClickHouse, and MinIO. Set the MinIO upload secret keys to the same value as `MINIO_ROOT_PASSWORD`, as required by the Compose stack. Add these local Compose settings to its `.env` file:

```env
COMPOSE_PROJECT_NAME=rapidauth-langfuse-local
TELEMETRY_ENABLED=false
```

`COMPOSE_PROJECT_NAME` scopes container, network, and volume names so this stack stays separate from other Compose projects on the machine. Keep the name unique for every local Langfuse installation. Start it with:

```bash
docker compose up -d
```

Open `http://127.0.0.1:3000`, create a project, and copy its public and secret API keys. Set the gateway's `LANGFUSE_BASE_URL` to `http://127.0.0.1:3000` and configure `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` in the gateway's own `.env`. Set `LANGFUSE_ENVIRONMENT` if you want an environment label. Then restart the gateway. Stop this stack from the Langfuse checkout with `docker compose down`.

### What the gateway records

- A trace named `agent-turn` per user turn, using the plugin's `turnId` as the Langfuse trace ID. Each model request is a `chat-round-<round>` span with provider, model, reasoning effort, plugin and gateway versions, locale, round, and timing data. Token usage and cost stay on the AI SDK generation.
- Tool and confirmation observations named `tool:<actionName>` and `confirmation:<actionName>`, with their timestamps or duration, outcome, and correlation metadata. A final `turn` event adds total duration, round count, tool call count, abort state, and optional error code to the trace.
- Numeric `user-feedback` scores (`1` or `-1`) attached to the turn trace, with an optional comment.
- One `dictation-session` trace per live dictation session, with a SHA-256 hash of the subject as `userId`, audio duration, chunk count, average and maximum provisional-text latency, phrase count, and whether the session finished, was cancelled, or expired.

### Content and privacy

`AGENT_TELEMETRY_RECORD_CONTENT` defaults to `false`, so chat prompts, responses, tool call content, and dictation transcripts are omitted. Set it to `true` only if you want chat content and dictation transcripts stored in Langfuse. Audio is never stored. Tool execution and confirmation events never include tool input or output, even when content recording is enabled. API keys, bearer tokens, and the raw dictation subject are never sent to Langfuse.

If any one of `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, or `LANGFUSE_SECRET_KEY` is missing, telemetry stays disabled. Partial configuration produces a sanitized startup warning that lists only the missing variable names.

## HTTP Contract (v1)

### Transport Security

- Production traffic between RapidAuth and `rapidauth-agent-gateway` **must use HTTPS** (terminate TLS at your reverse proxy, load balancer, or platform edge).
- Plaintext `http://` is permitted **only** for local or container development hosts: `localhost`, `127.0.0.1`, and `host.docker.internal`.

### Authentication

- Protected endpoints require the `Authorization: Bearer <AGENT_GATEWAY_TOKEN>` header.
- Token comparison uses constant-time comparison (`crypto.timingSafeEqual`) to avoid timing side channels.
- Missing, malformed, or mismatched tokens return `401` with `{ "ok": false, "code": "UNAUTHORIZED", "message": "..." }`.

### Encryption & Canonical `keyFingerprint`

- Provider API keys are encrypted by RapidAuth using **RSA-OAEP with SHA-256** and encoded as standard base64 (`encryptedKey`, max `4096` characters).
- Decrypted plaintext keys must be non-empty, contain no whitespace, and be at most `400` characters long.
- The gateway derives the public key from `AGENT_KEYS_PRIVATE_KEY`, exports it as canonical **SPKI DER** bytes (`key.export({ type: 'spki', format: 'der' })`), and computes its lowercase 64-character **SHA-256 hex digest** as `keyFingerprint`.
- Computing the fingerprint from SPKI DER guarantees that RapidAuth and the gateway produce the exact same `keyFingerprint` regardless of PEM line endings or whitespace, without exposing any key material.

### Supported Providers (Closed Enum)

Only these provider identifiers are accepted in v1:

- `anthropic`
- `openai`
- `google`
- `openrouter`

### Error Codes (Closed Enum)

Every error response uses `{ "ok": false, "code": "<CODE>", "message": "<summary>" }`. Stack traces, internal errors, and secrets are never returned.

| Code                          | HTTP Status         | Meaning                                                                                       |
| ----------------------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| `INVALID_REQUEST`             | `400` / `404`       | Malformed JSON, failed schema validation, unsupported provider, or unknown route.             |
| `UNAUTHORIZED`                | `401`               | Missing, malformed, or invalid `Authorization: Bearer` token.                                 |
| `DECRYPT_FAILED`              | `422`               | Ciphertext could not be decrypted with `AGENT_KEYS_PRIVATE_KEY` or plaintext key was invalid. |
| `INVALID_KEY`                 | `422` / SSE `error` | The upstream provider rejected the decrypted API key (`401`/`403` or provider auth error).    |
| `PROVIDER_UNAVAILABLE`        | `502` / `500` / SSE | Upstream provider timed out (`10s`), was unreachable, returned a `5xx`, or failed mid-stream. |
| `AUDIO_TOO_LONG`              | `413`               | Dictation audio is longer than 120 seconds or the request body exceeds the size limit.        |
| `TRANSCRIPTION_UNAVAILABLE`   | `503`               | Speech-to-text is disabled, or the model failed to load or run.                               |
| `DICTATION_SESSION_NOT_FOUND` | `404`               | Live dictation session does not exist, expired, or belongs to another subject.                |

### Endpoints

#### `GET /v1/health`

Public health and key-identity endpoint (no Bearer token required).

Response `200 OK`:

```json
{
  "ok": true,
  "version": "0.7.0",
  "keyFingerprint": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
}
```

#### `POST /v1/keys/test`

Bearer-protected endpoint that decrypts a provider API key, validates it against the upstream provider's models endpoint (10-second timeout), and returns the normalized list of available models sorted by `id`.

Request headers:

```http
Authorization: Bearer <AGENT_GATEWAY_TOKEN>
Content-Type: application/json
```

Request body:

```json
{
  "provider": "openai",
  "encryptedKey": "<base64-rsa-oaep-sha256-ciphertext>"
}
```

Response `200 OK`:

```json
{
  "ok": true,
  "models": [
    { "id": "gpt-4.1", "name": "gpt-4.1" },
    { "id": "gpt-4.1-mini", "name": "gpt-4.1-mini" }
  ]
}
```

Error response (`400`, `401`, `422`, `502`):

```json
{
  "ok": false,
  "code": "DECRYPT_FAILED",
  "message": "Failed to decrypt API key"
}
```

#### `POST /v1/chat/stream`

Bearer-protected endpoint that decrypts a provider API key, executes a single streaming chat turn against the requested LLM provider, and streams normalized Server-Sent Events (SSE) back to the caller. Tool definitions are forwarded without execution handlers so tool calls are emitted to `rapidauth-plugin-agent` for caller-side execution.

Request headers:

```http
Authorization: Bearer <AGENT_GATEWAY_TOKEN>
Content-Type: application/json
```

Request body:

```json
{
  "provider": "anthropic",
  "encryptedKey": "<base64-rsa-oaep-sha256-ciphertext>",
  "model": "claude-sonnet-4-6",
  "system": "You are a helpful RapidAuth assistant.",
  "systemContext": "The current person works in the North America region.",
  "messages": [
    { "role": "user", "content": "List the latest 5 users." },
    {
      "role": "assistant",
      "content": "",
      "toolCalls": [{ "toolCallId": "call_1", "toolName": "users.list", "input": { "limit": 5 } }]
    },
    {
      "role": "tool",
      "toolCallId": "call_1",
      "toolName": "users.list",
      "result": { "users": [] }
    }
  ],
  "tools": [
    {
      "name": "users.list",
      "description": "Lists workspace users",
      "inputSchema": {
        "type": "object",
        "properties": { "limit": { "type": "integer" } }
      }
    }
  ],
  "telemetry": {
    "turnId": "0123456789abcdef0123456789abcdef",
    "sessionId": "conversation-id",
    "userId": "<lowercase-sha256-of-user-id>",
    "pluginVersion": "0.8.0",
    "locale": "es-MX",
    "round": 0
  }
}
```

`telemetry` is optional. Without it, the request creates no Langfuse turn trace. With it, each chat request creates a `chat-round-<round>` span under the trace whose ID is `turnId`. Token usage and cost are recorded on the AI SDK generation.

Request validation limits:

- `provider`: one of `anthropic`, `openai`, `google`, `openrouter`.
- `encryptedKey`: base64-encoded RSA-OAEP (SHA-256) ciphertext, `1..4096` characters.
- `model`: trimmed non-empty model identifier, up to `200` characters.
- `system` (optional): up to `16000` characters.
- `systemContext` (optional): up to `16000` characters of person- or turn-specific context. Older clients may omit it.
- `messages`: `1..100` messages discriminated by `role`:
  - `user`: `{ "role": "user", "content": "<1..64000 chars>" }`
  - `assistant`: `{ "role": "assistant", "content": "<0..64000 chars>", "toolCalls"?: [...] }` (must include non-empty `content` or at least one tool call)
  - `tool`: `{ "role": "tool", "toolCallId": "<1..200 chars>", "toolName": "<1..128 chars>", "result": <any JSON value> }`
- `tools` (optional): up to `64` definitions with unique `name` (`1..128` chars matching `^[a-zA-Z0-9._-]+$`), `description` (`1..2000` chars), and JSON Schema object `inputSchema`.

Prompt order is tools, fixed `system`, `systemContext`, then conversation history. OpenAI and Google receive both instruction fields joined with `\n\n` when both are present, without explicit cache markers. Anthropic places an ephemeral cache marker (5-minute lifetime, with no explicit TTL) on the fixed system message and on the last history message, whether it is a user, assistant, or tool result. An empty `systemContext` is omitted. OpenRouter uses those markers only for `anthropic/*` models; other models receive no explicit cache markers. Legacy clients can continue sending only `system`.

Reasoning levels `low`, `medium`, and `high` use adaptive thinking plus the selected `effort` for Claude Opus 4.6+, Sonnet 4.6+, Haiku 5.5+, and Fable models. Opus 4.5 receives `effort` without a `thinking` setting; earlier Opus, Sonnet, and Haiku models use token budgets. Unrecognized Claude model IDs default to adaptive thinking and `effort`, so newly released models do not receive legacy budgets. OpenRouter continues to receive `reasoning.effort`. Changing the reasoning level mid-conversation can invalidate cached Anthropic messages because changing reasoning parameters changes the cache identity.

Pre-stream JSON error responses (returned before SSE streaming begins):

- `400 Bad Request` (`INVALID_REQUEST`): malformed JSON or failed schema validation.
- `401 Unauthorized` (`UNAUTHORIZED`): missing, malformed, or mismatched Bearer token.
- `422 Unprocessable Entity` (`DECRYPT_FAILED`): ciphertext could not be decrypted with `AGENT_KEYS_PRIVATE_KEY` or the decrypted key was invalid.

Streaming response (`200 OK`):

Response headers:

```http
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
X-Accel-Buffering: no
```

Each SSE frame follows `event: <type>\ndata: <json>\n\n` using one of four event types:

- `text-delta`: incremental assistant text chunk (`{ "delta": string }`).
- `tool-call`: model-requested tool invocation (`{ "toolCallId": string, "toolName": string, "input": object }`).
- `finish`: completion metadata (`{ "finishReason": "stop" | "tool-calls" | "length" | "other", "usage": { "inputTokens": number, "outputTokens": number } }`).
- `error`: mid-stream failure (`{ "code": "INVALID_KEY" | "PROVIDER_UNAVAILABLE", "message": string }`), closing the stream without leaking raw provider errors, stack traces, or decrypted keys.

When the provider reports them, `finish.usage` also includes `cachedInputTokens` (tokens read from cache), `cacheWriteTokens` (tokens written to cache), and `reasoningTokens`; the event may include `timings: { firstTokenMs, totalMs }`.

Example SSE stream:

```text
event: text-delta
data: {"delta":"Checking "}

event: tool-call
data: {"toolCallId":"call_1","toolName":"users.list","input":{"limit":5}}

event: finish
data: {"finishReason":"tool-calls","usage":{"inputTokens":12,"outputTokens":8}}
```

Example mid-stream error frame:

```text
event: error
data: {"code":"INVALID_KEY","message":"Provider rejected the API key"}
```

#### `POST /v1/telemetry/events`

Bearer-protected endpoint for up to 50 content-free events on a turn. The body is `{ "turnId", "sessionId", "userId", "events": [...] }`, with the same 32-character lowercase hex trace ID, conversation ID, and hashed user ID used by chat telemetry. Event variants:

- `{ "type": "tool", "toolCallId", "actionName", "startedAt", "durationMs", "outcome": "executed" | "failed" | "confirmation_required" | "card_opened" | "not_allowed" }`
- `{ "type": "confirmation", "toolCallId", "actionName", "outcome": "confirmed" | "cancelled" | "failed" | "expired", "decidedAt" }`
- `{ "type": "turn", "totalMs", "rounds", "toolCalls", "aborted", "errorCode?" }`

Success is `202 { "ok": true }`, even when Langfuse is disabled. Invalid JSON or schema returns `400 INVALID_REQUEST`. Tool and confirmation events create observations in trace `turnId`; the `turn` event updates its summary metadata. Tool inputs and outputs are not accepted or recorded.

#### `POST /v1/telemetry/scores`

Bearer-protected endpoint accepting `{ "turnId", "sessionId", "userId", "name": "user-feedback", "value": 1 | -1, "comment?" }`. Comments are limited to 500 characters. The gateway creates a numeric Langfuse score attached to trace `turnId` (forwarding only `traceId` as the association) and returns `202 { "ok": true }`, also when Langfuse is disabled. Invalid JSON or schema returns `400 INVALID_REQUEST`.

#### `GET /v1/telemetry/performance?range=today|7d|30d|90d`

Bearer-protected read-only summary for the agent performance page. `range` defaults to `7d`; unsupported ranges return `400 INVALID_REQUEST`. The current and previous windows have equal duration, and the previous one ends where the current one begins.

The gateway reads aggregates from Langfuse's v2 metrics API, turn/action observations from v2 observations, and individual feedback from v3 scores. Requests time out after five seconds. If `LANGFUSE_ENVIRONMENT` is set, the results are filtered to that environment; otherwise the response sets `allEnvironments: true`. Results are cached in memory for 60 seconds per range.

When Langfuse credentials are missing, the endpoint returns `200 { "ok": true, "available": false, "reason": "not_configured" }`. If Langfuse fails, it returns `503 { "ok": false, "code": "PROVIDER_UNAVAILABLE", "message": "Performance data is unavailable" }` without exposing provider details.

An available response includes current and previous totals (`turns`, `waitTimeP95Ms`, `totalTimeP95Ms`, `unansweredTurns`, `writeAttempts`, `writeFailures`, `feedbackCount`, `dislikeCount`, `dictationSessions`, `dictationPartialP95Ms`, `inputTokens`, `cachedInputTokens`, `totalCost`, `modelShare`, and `avgRounds`), a daily series, failing actions, error reasons, review turns, recent dislike comments, and `allEnvironments`. The three p95 fields are `null` when no matching observations are available. `totalTimeP95Ms` uses closed turns from gateway 0.6.0 or newer; older turns are excluded from unanswered counts, average rounds, and error/not-closed review rows. `modelShare` is the fraction from 0 to 1 of summed model generation time over summed turn time, and `cachedInputTokens` is `null` when Langfuse has no cached-input usage bucket. Turn counts, costs and token totals use the v2 Metrics API. Since Langfuse cannot filter metrics by arbitrary observation metadata, `totalTimeP95Ms`, `unansweredTurns`, `avgRounds`, write counts, aged unclosed-turn checks, review rows and failing-action details use cursor-paginated observations capped at 5,000 rows. Each review turn includes its `userId` hash; each dislike comment is `{ "userId", "comment", "at" }`, so the plugin can hide other users' content. The endpoint never returns message text, even when `AGENT_TELEMETRY_RECORD_CONTENT=true`.

Only tool actions marked `effect=write` count as write attempts. Failures include failed or disallowed write tools and failed confirmations linked to those tools by `toolCallId`. An `agent-turn` with `metadata.gatewayVersion` at semver 0.6.0 or newer and no close event after five minutes counts as `not_closed`. Review turns are limited to ten and sorted by severity, then newest first.

#### `POST /v1/audio/transcriptions`

Dictation. By default the gateway uses the user's own connected provider when it can transcribe audio (`openai`, `google`, `openrouter`) and falls back to local Parakeet TDT 0.6B v3 int8 with Silero VAD (`sherpa-onnx-node`), which needs no API key. Set `AGENT_STT_ENGINE=whisper` to use the existing Whisper engine instead. Anthropic has no audio input or speech-to-text API, so it never transcribes; with an Anthropic chat key the local model is used. Requires `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`.

Request body (strict JSON object):

```json
{ "audio": "<base64>", "sampleRate": 16000, "language": "en" }
```

- `audio`: base64 of little-endian signed 16-bit PCM, mono, 16 kHz. Empty audio, invalid base64, or an odd byte length returns `400 INVALID_REQUEST`.
- `sampleRate`: must be `16000`.
- `provider` (optional): `openai`, `google` or `openrouter` (`anthropic` returns `400`). Must be sent together with `encryptedKey` (same RSA-OAEP scheme as `/v1/chat/stream`), or both omitted.
- `model` (optional, max 200 chars): the user's chat model. OpenAI ignores it and uses `AGENT_STT_OPENAI_MODEL` (transcription model). Google uses it only when it starts with `gemini`, otherwise `AGENT_STT_GOOGLE_MODEL`. OpenRouter requires it (audio is sent to that model as a WAV file); without it the local model is used.
- If the provider fails (invalid key, provider error, a model that cannot take audio, 60 s timeout) or the key cannot be decrypted, the gateway logs a sanitized warning (never the key) and falls back to the local model. If local speech-to-text is disabled too, the response is `503 TRANSCRIPTION_UNAVAILABLE`.
- `language` (optional): `en` or `es`. When provided, it is forced. When omitted, the gateway detects the spoken language (English or Spanish) with one decoder pass over the first 30 seconds, then transcribes in that language, so Spanish speech is never translated to English.
- Audio longer than 120 seconds (3,840,000 decoded bytes) or a body above the limit (about 5.2 MB) returns `413 AUDIO_TOO_LONG`.

Success `200`: `{ "ok": true, "text": "...", "language": "en", "engine": "local" }` (`text` is trimmed and `""` when nothing was said; `language` is the optional `en` or `es` used by the local engine or the requested one; `engine` is always present: `openai`, `google`, `openrouter` or `local`). If the feature is disabled or the model fails to load or run, the response is `503 TRANSCRIPTION_UNAVAILABLE`.

Operational notes:

- The selected local model loads lazily on the first request. Parakeet and Silero VAD are downloaded from the `k2-fsa/sherpa-onnx` `asr-models` GitHub release into `AGENT_STT_CACHE_DIR` and SHA-256 checked before installation; keep the directory on a persistent volume. `AGENT_STT_WARMUP=true` loads the selected engine at boot. Whisper continues to use the Hugging Face cache configured by `AGENT_STT_MODEL`.
- Inference runs on the CPU, one request at a time (requests queue), so concurrent dictation uses at most one core-heavy job.
- A recording with only silence may come back as filler text such as `you`; the client should ignore very short results from silent input.

#### Live dictation sessions

The gateway also supports incremental browser dictation with Parakeet v3 and Silero VAD. All routes require `Authorization: Bearer <AGENT_GATEWAY_TOKEN>`. Audio is base64 little-endian PCM16, mono, 16 kHz. Live sessions are unavailable when `AGENT_STT_ENABLED=false`, `AGENT_STT_ENGINE=whisper`, or the Parakeet model cannot load.

Start a session with `POST /v1/audio/dictation/sessions` and `{ "subject": "<user-id>", "sampleRate": 16000 }`. A successful response is `201 { "ok": true, "sessionId": "...", "engine": "parakeet", "maxSeconds": 120, "chunkMaxSeconds": 2 }`. The `subject` must be repeated on each later request.

Send `POST /v1/audio/dictation/sessions/:sessionId/chunks` with `{ "subject": "<user-id>", "seq": 0, "audio": "<base64-pcm16>" }`. Sequence numbers start at 0, increment by one, and chunks can be at most 2 seconds. The response returns `partial` for the currently open phrase and `finals` for phrases closed by a pause. The provisional text is recalculated only after the open phrase grows by at least 0.4 seconds. Audio and transcript text are never written to logs.

With Langfuse enabled, each live session is a `dictation-session` trace. It records the subject's SHA-256 hash as `userId`, audio duration, number of chunks, average and maximum latency for provisional text, phrase count, and the `finished`, `cancelled`, or `expired` result. Audio is never saved; transcript text follows `AGENT_TELEMETRY_RECORD_CONTENT`.

Finish with `POST /v1/audio/dictation/sessions/:sessionId/finish` and `{ "subject": "<user-id>" }`; the response contains any remaining `finals` and the complete `text`. Cancel with `POST /v1/audio/dictation/sessions/:sessionId/cancel` and the same subject body; it returns `{ "ok": true }` without transcription. Sessions expire after 30 seconds without an accepted chunk, allow at most 120 seconds of audio, and share the `AGENT_STT_MAX_SESSIONS` process limit (default 4). Full sessions return `503 TRANSCRIPTION_UNAVAILABLE`; overlong sessions return `413 AUDIO_TOO_LONG`; a missing, expired, or subject-mismatched session returns `404 DICTATION_SESSION_NOT_FOUND`.

## Running with Docker & Deployment

### Docker Compose

Ensure `.env` contains `AGENT_GATEWAY_TOKEN` and `AGENT_KEYS_PRIVATE_KEY` (and optional `PORT`), then run:

```bash
docker compose up --build -d
```

Check container health:

```bash
docker compose ps
curl http://127.0.0.1:4100/v1/health
```

Docker Compose stores downloaded speech-to-text models in the `stt-models` named volume, so they survive rebuilds.

### Standalone Docker Image

The multi-stage `Dockerfile` builds the bundle with `oven/bun:1-slim`, installs production-only dependencies, and runs as the non-root `node` user on `node:24-bookworm-slim` (Debian/glibc, because ONNX Runtime does not run on Alpine/musl) with a built-in `HEALTHCHECK` against `http://127.0.0.1:${PORT:-4100}/v1/health`.

```bash
docker build -t rapidauth-agent-gateway:latest .
docker run -d \
  --name rapidauth-agent-gateway \
  --env-file .env \
  -p 4100:4100 \
  -v stt-models:/app/.cache/stt-models \
  --restart unless-stopped \
  rapidauth-agent-gateway:latest
```

### Standalone Node.js Service

You can also build and run the bundled server directly on Node.js 24 LTS (behind a TLS-terminating reverse proxy such as Nginx, Caddy, or a managed cloud ingress):

```bash
bun install --frozen-lockfile
bun run build
NODE_ENV=production node dist/server.js
```

## Scripts & Quality Checks

| Command                 | Description                                                               |
| ----------------------- | ------------------------------------------------------------------------- |
| `bun run dev`           | Run the gateway locally with Bun watch mode.                              |
| `bun run build`         | Bundle `src/server.ts` for Node.js into `dist/server.js`.                 |
| `bun run start`         | Start the built Node.js bundle (`node dist/server.js`).                   |
| `bun run typecheck`     | Run TypeScript type checking (`tsc --noEmit`).                            |
| `bun run lint`          | Run ESLint with zero warnings allowed (`--max-warnings 0`).               |
| `bun run format`        | Format repository files with Prettier.                                    |
| `bun run format:check`  | Verify formatting without modifying files.                                |
| `bun run test`          | Run the Vitest unit and route test suite.                                 |
| `bun run test:coverage` | Run Vitest with v8 coverage enforcement (100% across all metrics).        |
| `bun run keys:generate` | Generate a new RSA-2048 keypair, `keyFingerprint`, and bearer token.      |
| `bun run deps:check`    | Verify all `package.json` dependency versions are pinned to exact semver. |

## License

[MIT](./LICENSE) © 2026 CodeLab614
