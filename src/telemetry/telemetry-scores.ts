import type { TelemetryScoreRequest } from './contract';

// The observation payload accepted by the Langfuse public score endpoint.
interface SingleScorePayload {
  traceId: string;
  name: string;
  value: number;
  dataType: 'NUMERIC';
  comment?: string;
  environment?: string;
}

// Dependencies used by score delivery without coupling it to telemetry startup.
export interface ScoreSenderDependencies {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  environment?: string;
  fetchScore?: typeof fetch;
  warn: (message: string) => void;
}

// Returns a safe error category without exposing response text or request data.
function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { status?: unknown; statusCode?: unknown; name?: unknown };
    const status = candidate.statusCode ?? candidate.status;
    if (typeof status === 'number' && Number.isInteger(status)) return `HTTP ${status}`;
    if (
      typeof candidate.name === 'string' &&
      /^(?:Error|[A-Za-z][A-Za-z0-9]*Error)$/.test(candidate.name)
    ) {
      return candidate.name;
    }
  }
  return 'UnknownError';
}

/** Creates an isolated Langfuse public score transport. */
export function createScoreSender({
  baseUrl,
  publicKey,
  secretKey,
  environment,
  fetchScore = (...args) => fetch(...args),
  warn,
}: ScoreSenderDependencies) {
  const warnedAt = new Map<string, number>();
  const warnFailure = (error: unknown) => {
    const code = safeErrorCode(error);
    const now = Date.now();
    if (now - (warnedAt.get(code) ?? 0) < 60_000) return;
    warnedAt.set(code, now);
    warn(`Langfuse scores failed (${code})`);
  };

  return {
    send(params: TelemetryScoreRequest): void {
      try {
        const payload: SingleScorePayload = {
          traceId: params.turnId,
          name: params.name,
          value: params.value,
          dataType: 'NUMERIC',
          ...(params.comment !== undefined ? { comment: params.comment } : {}),
          ...(environment !== undefined ? { environment } : {}),
        };
        const authorization = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
        void fetchScore(`${baseUrl.replace(/\/$/, '')}/api/public/scores`, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authorization}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(3000),
        })
          .then((response) => {
            if (!response.ok) warnFailure({ status: response.status });
          })
          .catch((error: unknown) => warnFailure(error));
      } catch (error) {
        // Score delivery failures never affect the HTTP acknowledgement.
        warnFailure(error);
      }
    },
  };
}
