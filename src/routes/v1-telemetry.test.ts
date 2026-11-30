import { describe, expect, it, vi } from 'vitest';

import type { TelemetryService } from '../telemetry/telemetry';
import { createTelemetryRouter } from './v1-telemetry';

const token = 'gateway-token-0123456789abcdef';
const identity = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
};

function createTelemetry() {
  return {
    enabled: true,
    recordContent: false,
    beginChat: vi.fn(() => undefined),
    recordEvents: vi.fn(),
    recordScore: vi.fn(),
    beginDictation: vi.fn(() => undefined),
    shutdown: vi.fn(async () => undefined),
  } as unknown as TelemetryService;
}

describe('telemetry routes', () => {
  it('requires Bearer auth and validates event batches before recording', async () => {
    const telemetry = createTelemetry();
    const router = createTelemetryRouter(token, telemetry);
    const body = { ...identity, events: [] };
    const unauthorized = await router.request('/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(unauthorized.status).toBe(401);

    const invalid = await router.request('/events', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...identity, events: Array(51).fill({ type: 'turn' }) }),
    });
    expect(invalid.status).toBe(400);
    expect(telemetry.recordEvents).not.toHaveBeenCalled();

    const invalidScore = await router.request('/scores', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...identity, name: 'unsupported-score', value: 0 }),
    });
    expect(invalidScore.status).toBe(400);

    const malformedScore = await router.request('/scores', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{bad',
    });
    expect(malformedScore.status).toBe(400);
  });

  it('accepts valid event batches and user-feedback scores with 202', async () => {
    const telemetry = createTelemetry();
    const router = createTelemetryRouter(token, telemetry);
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const events = [{ type: 'turn', totalMs: 90, rounds: 2, toolCalls: 1, aborted: false }];
    const eventsResponse = await router.request('/events', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...identity, events }),
    });
    expect(eventsResponse.status).toBe(202);
    expect(await eventsResponse.json()).toEqual({ ok: true });
    expect(telemetry.recordEvents).toHaveBeenCalledWith({ ...identity, events });

    const score = { ...identity, name: 'user-feedback', value: 1, comment: 'Helpful' };
    const scoreResponse = await router.request('/scores', {
      method: 'POST',
      headers,
      body: JSON.stringify(score),
    });
    expect(scoreResponse.status).toBe(202);
    expect(await scoreResponse.json()).toEqual({ ok: true });
    expect(telemetry.recordScore).toHaveBeenCalledWith(score);
  });

  it('returns 400 for invalid JSON and acknowledges valid requests when telemetry is disabled', async () => {
    const telemetry = createTelemetry();
    telemetry.enabled = false;
    const router = createTelemetryRouter(token, telemetry);
    const response = await router.request('/events', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: '{bad',
    });
    expect(response.status).toBe(400);
    expect(telemetry.recordEvents).not.toHaveBeenCalled();

    const disabledResponse = await router.request('/scores', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...identity, name: 'user-feedback', value: -1 }),
    });
    expect(disabledResponse.status).toBe(202);
    expect(telemetry.recordScore).not.toHaveBeenCalled();

    const disabledEventsResponse = await router.request('/events', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...identity, events: [] }),
    });
    expect(disabledEventsResponse.status).toBe(202);
    expect(telemetry.recordEvents).not.toHaveBeenCalled();
  });
});
