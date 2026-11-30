import { describe, expect, it, vi } from 'vitest';

import type { TelemetryService } from './telemetry';
import { registerTelemetryShutdown } from './telemetry-shutdown';

describe('registerTelemetryShutdown', () => {
  it('closes HTTP before flushing telemetry and exiting', async () => {
    const handlers = new Map<string, () => void>();
    const processSurface = {
      once: vi.fn((signal: 'SIGTERM' | 'SIGINT', listener: () => void) => {
        handlers.set(signal, listener);
      }),
      exit: vi.fn(),
    };
    let closeCallback: (() => void) | undefined;
    const server = {
      close: vi.fn((callback: () => void) => {
        closeCallback = callback;
      }),
    };
    const telemetry: TelemetryService = {
      enabled: true,
      recordContent: false,
      beginChat: vi.fn(() => undefined),
      recordEvents: vi.fn(),
      recordScore: vi.fn(),
      beginDictation: vi.fn(() => undefined),
      shutdown: vi.fn(async () => undefined),
    };

    registerTelemetryShutdown(telemetry, server, processSurface);
    expect(processSurface.once).toHaveBeenCalledTimes(2);
    handlers.get('SIGTERM')?.();
    expect(server.close).toHaveBeenCalledOnce();
    expect(telemetry.shutdown).not.toHaveBeenCalled();
    closeCallback?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(telemetry.shutdown).toHaveBeenCalledOnce();
    expect(processSurface.exit).toHaveBeenCalledWith(0);
  });

  it('exits after telemetry shutdown fails', async () => {
    const handlers = new Map<string, () => void>();
    const processSurface = {
      once: vi.fn((signal: 'SIGTERM' | 'SIGINT', listener: () => void) => {
        handlers.set(signal, listener);
      }),
      exit: vi.fn(),
    };
    const server = { close: vi.fn((callback: () => void) => callback()) };
    const telemetry: TelemetryService = {
      enabled: true,
      recordContent: false,
      beginChat: vi.fn(() => undefined),
      recordEvents: vi.fn(),
      recordScore: vi.fn(),
      beginDictation: vi.fn(() => undefined),
      shutdown: vi.fn(async () => {
        throw new Error('sanitized failure');
      }),
    };

    registerTelemetryShutdown(telemetry, server, processSurface);
    handlers.get('SIGINT')?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(processSurface.exit).toHaveBeenCalledWith(0);
  });
});
