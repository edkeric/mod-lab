import { describe, expect, it } from 'vitest';

/**
 * Smoke test: proves the Vitest + TypeScript + path-alias wiring works before
 * we build anything on top of it. Replaced by real suites as modules land.
 */
describe('toolchain', () => {
  it('executes TypeScript test files', () => {
    expect(1 + 1).toBe(2);
  });
});
