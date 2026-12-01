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
  '{{and .State.Running (not .State.Paused) (not .State.Restarting)}}\t{{index .Config.Labels "pospay.test-lane"}}\t{{index .Config.Labels "pospay.test-worktree"}}\t{{range index .NetworkSettings.Ports "5432/tcp"}}{{.HostIp}}:{{.HostPort}} {{end}}';

function dockerOutput(args: readonly string[]): string {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 5000 });
  if (result.status !== 0) throw new Error(laneRequired);
  return result.stdout.trim();
}

/** Docker port mappings describe the Vitest host only when the daemon is local. */
function localDockerEndpoint(): string {
  const context = process.env['DOCKER_CONTEXT'];
  const hostOverride = process.env['DOCKER_HOST'];
  const endpoint =
    hostOverride && !context
      ? hostOverride
      : dockerOutput([
          'context',
          'inspect',
          '--format',
          '{{.Endpoints.docker.Host}}',
          ...(context ? ['--', context] : []),
        ]);
  const localSocket =
    process.platform === 'win32' ? /^npipe:\/\/\/\/\.\/pipe\/[^/\\]+$/ : /^unix:\/\/\/[^/]/;
  if (!localSocket.test(endpoint)) {
    throw new Error(
      'Benchmark Docker endpoint must use a local Unix socket or Windows named pipe. Unset a TCP or SSH DOCKER_HOST first (docker context use does not override it), then select a local socket-based Docker context.',
    );
  }
  return endpoint;
}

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
  const inspection = dockerOutput([
    '--host',
    localDockerEndpoint(),
    'inspect',
    '--type',
    'container',
    '--format',
    laneDetails,
    `pospay-test-${lane}`,
  ]);
  if (inspection !== `true\t${lane}\t${worktree}\t${host}:${port}`) {
    throw new Error(laneRequired);
  }
  return setupDatabase(project);
}
