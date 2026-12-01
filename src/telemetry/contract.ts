import { z } from 'zod';

// Maximum number of events accepted in one telemetry request.
export const MAX_TELEMETRY_EVENTS = 50;

// Correlation identifiers shared by all telemetry events for one chat turn.
const telemetryIdentitySchema = z.object({
  turnId: z.string().regex(/^[0-9a-f]{32}$/),
  sessionId: z.string().min(1).max(200),
  userId: z.string().regex(/^[0-9a-f]{64}$/),
});

// Safe tool completion event; content-bearing input/output fields are rejected.
const toolTelemetryEventSchema = z
  .object({
    type: z.literal('tool'),
    toolCallId: z.string().min(1).max(200),
    actionName: z.string().min(1).max(128),
    startedAt: z.iso.datetime(),
    durationMs: z.number().nonnegative().finite(),
    effect: z.enum(['read', 'write']).optional(),
    outcome: z.enum(['executed', 'failed', 'confirmation_required', 'card_opened', 'not_allowed']),
  })
  .strict();

// Safe user confirmation event with the decision timestamp.
const confirmationTelemetryEventSchema = z
  .object({
    type: z.literal('confirmation'),
    toolCallId: z.string().min(1).max(200),
    actionName: z.string().min(1).max(128),
    outcome: z.enum(['confirmed', 'cancelled', 'failed', 'expired']),
    decidedAt: z.iso.datetime(),
  })
  .strict();

// Summary event sent once the plugin closes the turn.
const turnTelemetryEventSchema = z
  .object({
    type: z.literal('turn'),
    totalMs: z.number().nonnegative().finite(),
    rounds: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    aborted: z.boolean(),
    firstTextMs: z.number().int().nonnegative().optional(),
    errorCode: z.string().min(1).max(128).optional(),
  })
  .strict();

// Discriminated union of content-free events accepted by the gateway.
export const telemetryEventSchema = z.discriminatedUnion('type', [
  toolTelemetryEventSchema,
  confirmationTelemetryEventSchema,
  turnTelemetryEventSchema,
]);

// Validated body for POST /v1/telemetry/events.
export const telemetryEventsRequestSchema = telemetryIdentitySchema.extend({
  events: z.array(telemetryEventSchema).max(MAX_TELEMETRY_EVENTS),
});

// TypeScript representation of a validated telemetry event batch.
export type TelemetryEventsRequest = z.infer<typeof telemetryEventsRequestSchema>;

// Validated body for POST /v1/telemetry/scores.
export const telemetryScoreRequestSchema = telemetryIdentitySchema
  .extend({
    name: z.literal('user-feedback'),
    value: z.union([z.literal(1), z.literal(-1)]),
    comment: z.string().max(500).optional(),
  })
  .strict();

// TypeScript representation of a validated user-feedback score.
export type TelemetryScoreRequest = z.infer<typeof telemetryScoreRequestSchema>;
