import { describe, expect, it } from 'vitest';

import { telemetryEventsRequestSchema, telemetryScoreRequestSchema } from './contract';

const base = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
};

describe('telemetry request schemas', () => {
  it('accepts bounded tool, confirmation, and turn events', () => {
    expect(
      telemetryEventsRequestSchema.parse({
        ...base,
        events: [
          {
            type: 'tool',
            toolCallId: 'call-1',
            actionName: 'users.list',
            startedAt: '2026-11-30T12:00:00.000Z',
            durationMs: 12,
            outcome: 'executed',
          },
          {
            type: 'confirmation',
            toolCallId: 'call-1',
            actionName: 'users.delete',
            outcome: 'confirmed',
            decidedAt: '2026-11-30T12:00:01.000Z',
          },
          { type: 'turn', totalMs: 100, rounds: 2, toolCalls: 1, aborted: false },
        ],
      }).events,
    ).toHaveLength(3);
  });

  it('accepts optional performance fields and rejects invalid values', () => {
    const baseTool = {
      type: 'tool',
      toolCallId: 'call-1',
      actionName: 'users.list',
      startedAt: '2026-11-30T12:00:00.000Z',
      durationMs: 12,
      outcome: 'executed',
    };
    const baseTurn = { type: 'turn', totalMs: 100, rounds: 2, toolCalls: 1, aborted: false };

    expect(
      telemetryEventsRequestSchema.parse({
        ...base,
        events: [
          { ...baseTool, effect: 'read' },
          { ...baseTurn, firstTextMs: 0 },
        ],
      }).events,
    ).toMatchObject([{ effect: 'read' }, { firstTextMs: 0 }]);
    expect(
      telemetryEventsRequestSchema.parse({ ...base, events: [baseTool, baseTurn] }).events,
    ).toHaveLength(2);
    expect(
      telemetryEventsRequestSchema.safeParse({
        ...base,
        events: [{ ...baseTool, effect: 'other' }],
      }).success,
    ).toBe(false);
    expect(
      telemetryEventsRequestSchema.safeParse({
        ...base,
        events: [{ ...baseTurn, firstTextMs: -1 }],
      }).success,
    ).toBe(false);
    expect(
      telemetryEventsRequestSchema.safeParse({
        ...base,
        events: [{ ...baseTurn, firstTextMs: 1.5 }],
      }).success,
    ).toBe(false);
  });

  it('rejects more than fifty events and tool content fields', () => {
    const event = {
      type: 'tool',
      toolCallId: 'call-1',
      actionName: 'users.list',
      startedAt: '2026-11-30T12:00:00.000Z',
      durationMs: 12,
      outcome: 'executed',
    };
    expect(
      telemetryEventsRequestSchema.safeParse({ ...base, events: Array(51).fill(event) }).success,
    ).toBe(false);
    expect(
      telemetryEventsRequestSchema.safeParse({
        ...base,
        events: [{ ...event, input: { private: true } }],
      }).success,
    ).toBe(false);
  });

  it('accepts only user-feedback scores with numeric values and bounded comments', () => {
    expect(
      telemetryScoreRequestSchema.parse({
        ...base,
        name: 'user-feedback',
        value: -1,
        comment: 'No',
      }).value,
    ).toBe(-1);
    expect(
      telemetryScoreRequestSchema.safeParse({ ...base, name: 'other', value: 1 }).success,
    ).toBe(false);
    expect(
      telemetryScoreRequestSchema.safeParse({ ...base, name: 'user-feedback', value: 0 }).success,
    ).toBe(false);
    expect(
      telemetryScoreRequestSchema.safeParse({
        ...base,
        name: 'user-feedback',
        value: 1,
        comment: 'x'.repeat(501),
      }).success,
    ).toBe(false);
  });
});
