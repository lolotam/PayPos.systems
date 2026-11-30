import { defineConfig } from 'vitest/config';

import base from './vitest.config.ts';

// The benchmark is opt-in. The default config keeps `src/**` only, so this file never enters the
// packages CI job; it is run on demand with `--config vitest.benchmark.config.ts`.
// The default global setup is reused unchanged, so the benchmark runs against the same migrated
// template database, the same roles and the same one-clone-per-file isolation as the DB suite.
// `include` is replaced (not merged) on purpose: the benchmark must run the bench folder only.
export default defineConfig({
  ...base,
  test: {
    ...(base.test ?? {}),
    include: ['bench/**/*.bench.spec.ts'],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
