import { describe, expect, it } from 'vitest';

import { isGatewayVersionAtLeast060 } from './gateway-version';

describe('gateway version compatibility', () => {
  it.each(['0.6.0', '0.6.1', '0.7.0', '1.0.0', '0.6.0+build.1'])(
    'accepts supported version %s',
    (version) => {
      expect(isGatewayVersionAtLeast060(version)).toBe(true);
    },
  );

  it.each([
    '0.5.9',
    '0.6.0-rc.1',
    '0.6.1-foo..bar',
    '0.6.0-01',
    'v0.6.0',
    '01.6.0',
    '',
    undefined,
    0,
  ])('rejects unsupported version %s', (version) => {
    expect(isGatewayVersionAtLeast060(version)).toBe(false);
  });
});
