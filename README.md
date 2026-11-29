# RapidAuth Agent Gateway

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
  "version": "0.2.0",
  "keyFingerprint": "64-character-lowercase-sha256-hex-digest"
}
```

## Environment Variables

### Gateway (`rapidauth-agent-gateway`)

| Variable                 | Required | Default | Description                                                                                                                                      |
| ------------------------ | -------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AGENT_GATEWAY_TOKEN`    | Yes      | —       | Shared bearer token used to authenticate requests from RapidAuth. Must be at least 16 characters after trimming (generate with `keys:generate`). |
| `AGENT_KEYS_PRIVATE_KEY` | Yes      | —       | 2048-bit RSA private key in PEM format (`PKCS#8` or `PKCS#1`). Single-line `.env` values with literal `\n` escapes are normalized automatically. |
| `PORT`                   | No       | `4100`  | TCP port the HTTP server listens on. Must be an integer between `1` and `65535`.                                                                 |

### Companion Variables in RapidAuth (`rapidauth-plugin-agent`)

Configure these matching values in your RapidAuth application:

| Variable                | Required | Description                                                                                                                 |
| ----------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_GATEWAY_URL`     | Yes      | Base URL of the gateway (for example `https://gateway.example.com` in production, or `http://localhost:4100` locally).      |
| `AGENT_GATEWAY_TOKEN`   | Yes      | Must match the gateway's `AGENT_GATEWAY_TOKEN` exactly.                                                                     |
| `AGENT_KEYS_PUBLIC_KEY` | Yes      | Matching RSA public key in PEM format (SPKI). Used by RapidAuth to encrypt provider keys and verify `keyFingerprint` match. |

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

| Code                   | HTTP Status         | Meaning                                                                                       |
| ---------------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| `INVALID_REQUEST`      | `400` / `404`       | Malformed JSON, failed schema validation, unsupported provider, or unknown route.             |
| `UNAUTHORIZED`         | `401`               | Missing, malformed, or invalid `Authorization: Bearer` token.                                 |
| `DECRYPT_FAILED`       | `422`               | Ciphertext could not be decrypted with `AGENT_KEYS_PRIVATE_KEY` or plaintext key was invalid. |
| `INVALID_KEY`          | `422` / SSE `error` | The upstream provider rejected the decrypted API key (`401`/`403` or provider auth error).    |
| `PROVIDER_UNAVAILABLE` | `502` / `500` / SSE | Upstream provider timed out (`10s`), was unreachable, returned a `5xx`, or failed mid-stream. |

### Endpoints

#### `GET /v1/health`

Public health and key-identity endpoint (no Bearer token required).

Response `200 OK`:

```json
{
  "ok": true,
  "version": "0.2.0",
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
  ]
}
```

Request validation limits:

- `provider`: one of `anthropic`, `openai`, `google`, `openrouter`.
- `encryptedKey`: base64-encoded RSA-OAEP (SHA-256) ciphertext, `1..4096` characters.
- `model`: trimmed non-empty model identifier, up to `200` characters.
- `system` (optional): up to `16000` characters.
- `messages`: `1..100` messages discriminated by `role`:
  - `user`: `{ "role": "user", "content": "<1..64000 chars>" }`
  - `assistant`: `{ "role": "assistant", "content": "<0..64000 chars>", "toolCalls"?: [...] }` (must include non-empty `content` or at least one tool call)
  - `tool`: `{ "role": "tool", "toolCallId": "<1..200 chars>", "toolName": "<1..128 chars>", "result": <any JSON value> }`
- `tools` (optional): up to `64` definitions with unique `name` (`1..128` chars matching `^[a-zA-Z0-9._-]+$`), `description` (`1..2000` chars), and JSON Schema object `inputSchema`.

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

### Standalone Docker Image

The multi-stage `Dockerfile` builds the bundle with `oven/bun:1-alpine`, installs production-only dependencies, and runs as the non-root `node` user on `node:24-alpine` with a built-in `HEALTHCHECK` against `http://127.0.0.1:${PORT:-4100}/v1/health`.

```bash
docker build -t rapidauth-agent-gateway:latest .
docker run -d \
  --name rapidauth-agent-gateway \
  --env-file .env \
  -p 4100:4100 \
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
| `bun run test:coverage` | Run Vitest with v8 coverage enforcement (95% minimum across all metrics). |
| `bun run keys:generate` | Generate a new RSA-2048 keypair, `keyFingerprint`, and bearer token.      |
| `bun run deps:check`    | Verify all `package.json` dependency versions are pinned to exact semver. |

## License

[MIT](./LICENSE) © 2026 CodeLab614
