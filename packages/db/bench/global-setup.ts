import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestProject } from 'vitest/node';

import setupDatabase from '../test/global-setup.ts';
import { readPgTestEnv } from '../test/pg-env.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const laneEnv = resolve(root, '.env.test.local');
const laneRequired =
  'Benchmark requires a running private Postgres lane owned by this worktree. Run node scripts/test-db/lane.mjs up <lane> from the repository root.';
const laneDetails =
  '{{.State.Running}}\t{{index .Config.Labels "pospay.test-lane"}}\t{{index .Config.Labels "pospay.test-worktree"}}\t{{range index .NetworkSettings.Ports "5432/tcp"}}{{.HostIp}}:{{.HostPort}} {{end}}';

/** Check lane ownership and the effective endpoint before the privileged database setup. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const override = existsSync(laneEnv) ? readFileSync(laneEnv, 'utf8') : '';
  const lane = /^# pospay-test-lane=([a-z0-9-]{1,32})\r?$/m.exec(override)?.[1];
  const declaredPort = /^POSPAY_TEST_PG_PORT=(\d{1,5})\r?$/m.exec(override)?.[1];
  if (!lane || !declaredPort || declaredPort === '5432') throw new Error(laneRequired);

  const { host, port } = readPgTestEnv();
  if (host !== '127.0.0.1' || port !== declaredPort) throw new Error(laneRequired);

  const path = resolve(root).replaceAll('\\', '/');
  const worktree = process.platform === 'win32' ? path.toLowerCase() : path;
  const inspection = spawnSync(
    'docker',
    ['inspect', '--type', 'container', '--format', laneDetails, `pospay-test-${lane}`],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (
    inspection.status !== 0 ||
    inspection.stdout.trim() !== `true\t${lane}\t${worktree}\t${host}:${port}`
  ) {
    throw new Error(laneRequired);
  }
  return setupDatabase(project);
}
