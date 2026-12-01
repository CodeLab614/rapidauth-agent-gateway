import { describe, expect, it, vi } from 'vitest';

import { createPerformanceCache } from './performance-cache';

describe('performance cache', () => {
  it('caches each range for 60 seconds and expires entries at the boundary', async () => {
    let now = 1_000;
    const cache = createPerformanceCache(() => now);
    const load = vi.fn(async (range: string) => range);

    expect(await cache.get('7d', load)).toBe('7d');
    expect(await cache.get('30d', load)).toBe('30d');
    expect(await cache.get('7d', load)).toBe('7d');
    expect(load).toHaveBeenCalledTimes(2);
    now += 60_000;
    await cache.get('7d', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('does not cache a rejected load', async () => {
    const cache = createPerformanceCache(() => 0);
    const load = vi.fn().mockRejectedValueOnce(new Error('failure')).mockResolvedValue('ok');

    await expect(cache.get('today', load)).rejects.toThrow('failure');
    await expect(cache.get('today', load)).resolves.toBe('ok');
  });
});
