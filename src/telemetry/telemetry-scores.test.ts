import { describe, expect, it, vi } from 'vitest';

import { createScoreSender } from './telemetry-scores';

// Valid feedback request used by the score transport tests.
const score = {
  turnId: '0123456789abcdef0123456789abcdef',
  sessionId: 'conversation-1',
  userId: 'a'.repeat(64),
  name: 'user-feedback' as const,
  value: -1 as const,
  comment: 'Not useful',
};

// Complete Langfuse settings shared by the tests.
function makeScoreSender(
  fetchScore: typeof fetch = vi.fn(async () => new Response(null, { status: 200 })),
  warn = vi.fn(),
  environment?: string,
) {
  return {
    sender: createScoreSender({
      baseUrl: 'https://langfuse.example.test/',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      environment,
      fetchScore,
      warn,
    }),
    fetchScore,
    warn,
  };
}

describe('Langfuse score delivery', () => {
  it('posts one object to the public endpoint with Basic auth and a three-second timeout', async () => {
    const { sender, fetchScore } = makeScoreSender(undefined, undefined, 'preview');
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');

    sender.send(score);
    await Promise.resolve();

    expect(timeoutSpy).toHaveBeenCalledWith(3000);
    expect(fetchScore).toHaveBeenCalledWith(
      'https://langfuse.example.test/api/public/scores',
      expect.objectContaining({
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from('public-key:secret-key').toString('base64')}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          traceId: score.turnId,
          name: score.name,
          value: score.value,
          dataType: 'NUMERIC',
          comment: score.comment,
          environment: 'preview',
        }),
        signal: expect.any(AbortSignal),
      }),
    );
    const [, request] = vi.mocked(fetchScore).mock.calls[0]!;
    expect(JSON.parse(String(request?.body))).not.toHaveProperty('sessionId');
    timeoutSpy.mockRestore();
  });

  it('omits a comment when it is not provided', async () => {
    const { sender, fetchScore } = makeScoreSender();

    sender.send({ ...score, value: 1, comment: undefined });
    await Promise.resolve();

    expect(fetchScore).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({
          traceId: score.turnId,
          name: score.name,
          value: 1,
          dataType: 'NUMERIC',
        }),
      }),
    );
    const [, request] = vi.mocked(fetchScore).mock.calls[0]!;
    expect(JSON.parse(String(request?.body))).not.toHaveProperty('sessionId');
    expect(JSON.parse(String(request?.body))).not.toHaveProperty('environment');
  });

  it('warns safely when the score endpoint responds with a non-success status', async () => {
    const fetchScore = vi.fn(async () => new Response(null, { status: 503 }));
    const warn = vi.fn();
    const { sender } = makeScoreSender(fetchScore, warn);

    sender.send(score);
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (HTTP 503)');
  });

  it('warns safely when score delivery throws a network exception', async () => {
    const fetchScore = vi.fn(async () => {
      throw new Error('private network detail');
    });
    const warn = vi.fn();
    const { sender } = makeScoreSender(fetchScore, warn);

    sender.send(score);
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (Error)');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private network');
  });

  it('contains synchronous fetch failures and rejected responses with safe status codes', async () => {
    const fetchScore = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => {
        throw new Error('synchronous network detail');
      })
      .mockRejectedValueOnce(
        Object.assign(new Error('private response body'), { statusCode: 503 }),
      );
    const warn = vi.fn();
    const { sender } = makeScoreSender(fetchScore, warn);

    sender.send(score);
    sender.send(score);
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (Error)');
    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (HTTP 503)');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private response body');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('synchronous network detail');
  });

  it('uses a generic warning for failures without a safe error name or status', async () => {
    const fetchScore = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(null)
      .mockRejectedValueOnce({ name: 'PrivateFailure' });
    const warn = vi.fn();
    const { sender } = makeScoreSender(fetchScore, warn);

    sender.send(score);
    sender.send(score);
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (UnknownError)');
  });

  it('uses native fetch when the transport is not injected', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));
    const sender = createScoreSender({
      baseUrl: 'https://langfuse.example.test',
      publicKey: 'public-key',
      secretKey: 'secret-key',
      warn: vi.fn(),
    });

    sender.send(score);
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledOnce();
    fetchMock.mockRestore();
  });

  it('limits repeated safe warnings for the same failure category', async () => {
    const fetchScore = vi.fn(async () => new Response(null, { status: 503 }));
    const warn = vi.fn();
    const { sender } = makeScoreSender(fetchScore, warn);

    sender.send(score);
    sender.send(score);
    await Promise.resolve();
    await Promise.resolve();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith('Langfuse scores failed (HTTP 503)');
  });
});
