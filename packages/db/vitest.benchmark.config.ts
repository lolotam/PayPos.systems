import { defineConfig } from 'vitest/config';

import base from './vitest.config.ts';

// The benchmark runs explicitly and delegates to the DB suite setup only after verifying its lane.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    globalSetup: ['./bench/global-setup.ts'],
    include: ['bench/**/*.bench.spec.ts'],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
