# AGENTS.md - RapidAuth Agent Gateway

Guidelines for engineers and AI coding agents working in `rapidauth-agent-gateway`.

## Project Overview

`rapidauth-agent-gateway` is a standalone Node.js + Hono HTTP service that runs alongside `rapidauth-plugin-agent`. It owns the private decryption key for user-supplied LLM provider API keys and performs outbound provider verification and (in later versions) streaming inference without ever exposing decrypted keys back to RapidAuth or logs.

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

Stack traces, internal errors, and secrets must never be exposed in error responses.

### Endpoints

- `GET /v1/health`
  - Response `200`: `{ ok: true, version, keyFingerprint }`
- `POST /v1/keys/test`
  - Request body: `{ provider, encryptedKey }` (`encryptedKey` is a base64-encoded RSA-OAEP ciphertext)
  - Success `200`: `{ ok: true, models: [{ id, name }] }`
  - Error: `{ ok: false, code, message }`
- `POST /v1/chat/stream`
  - Reserved for Piece 2 (streaming chat execution).

## Code & Repository Rules

1. **Language**: All code, identifiers, comments, JSDoc, tests, and documentation must be written in clear English.
2. **Exact dependency versions**: `bunfig.toml` sets `exact = true`. Never introduce `^` or `~` version ranges in `package.json`. Keep TypeScript below `6.1` (for `typescript-eslint` compatibility) and ESLint on `9.x`.
3. **One responsibility per file**: Keep modules focused and well under 500 lines of code (excluding blank lines and comments; enforced by ESLint `max-lines`).
4. **Sibling Vitest tests**: Every executable module in `src/` (except `src/server.ts`) must have a sibling `*.test.ts` file. Coverage thresholds are 95% minimum across lines, statements, functions, and branches (aim for 100%).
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
