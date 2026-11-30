import type { TelemetryService } from './telemetry';

// Process surface required to close the server on termination signals.
export interface TelemetryShutdownProcess {
  once(signal: 'SIGTERM' | 'SIGINT', listener: () => void): unknown;
  exit(code: number): void;
}

// HTTP server surface required by the shutdown signal handler.
export interface TelemetryShutdownServer {
  close(callback: (error?: Error) => void): void;
}

/**
 * Registers termination handlers that close HTTP, flush telemetry, and exit.
 */
export function registerTelemetryShutdown(
  telemetry: TelemetryService,
  server: TelemetryShutdownServer,
  processSurface: TelemetryShutdownProcess = process,
): void {
  const shutdown = () => {
    server.close(() => {
      void telemetry
        .shutdown()
        .catch(() => undefined)
        .finally(() => processSurface.exit(0));
    });
  };

  processSurface.once('SIGTERM', shutdown);
  processSurface.once('SIGINT', shutdown);
}
