#!/usr/bin/env node
// pos-assetlinks-image-smoke — فحص صورة الـPOS لملفات ارتباط التطبيق (#1398، O-6).
// السكربت بيبني `deploy/pos-nginx.conf` الحقيقي في صورة nginx الحقيقية مع fixture
// اصطناعية (بصمة محدش وافق عليها وقشرة تطبيق وهمية)،Fixture دي بتعدّي على الـrenderer
// الحقيقي عشان الفحص يغطّي السلسلة كلها: من الإعداد العام، لحد الرد اللي بيرجع من الـhost.
// وبعدين بيسأل الحاوية اللي شغالة نفس الأسئلة اللي بيسألها الـverifier بتاع Apple و Android:
//   - الـhost بتاع staging بيرد المستند كـJSON من غير redirect؛
//   - host مالوش مستند معتمد بيرد 404، وكمان كل مسار تاني في `/.well-known/`؛
//   - `/personal` لسه بيرجع لصفحة التطبيق.
// الـfixture اصطناعي عن قصد: البصمة المعتمدة بتاعة المالك، والفحص ما ينشرش بصمة حقيقية ولا
// بصمة شفناها من بناء مؤقت.

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { renderAll } from '../../apps/pos/scripts/render-assetlinks.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NGINX_IMAGE = 'nginxinc/nginx-unprivileged:1.30.5-alpine';
const STAGING_HOST = 'pos.staging.pospay.systems';
const PRODUCTION_HOST = 'pos.pospay.systems';
const UNKNOWN_HOST = 'pos.example.invalid';
const SHELL_MARKER = 'pospay-smoke-shell';
// بصمة مش شهادة ومش ممكن تكون شهادة: هدفها بس تثبت إن الملف اللي المالك يوافق عليه هو
// الملف اللي الـhost بيقدّمه.
const SYNTHETIC_FINGERPRINT = Array.from({ length: 32 }, () => '5A').join(':');

/** الأسئلة اللي الـverifier هيسألها، وكل واحد باسمه وشكل الرد المتوقّع. */
const CHECKS = [
  {
    name: 'the staging host answers the association document',
    host: STAGING_HOST,
    path: '/.well-known/assetlinks.json',
    expect: {
      status: 200,
      contentType: 'application/json',
      noRedirect: true,
      bodyMatches: (body) =>
        body.includes(SYNTHETIC_FINGERPRINT) && body.includes('systems.pospay.business.staging'),
    },
  },
  {
    name: 'the staging host answers the Apple association document',
    host: STAGING_HOST,
    path: '/.well-known/apple-app-site-association',
    expect: {
      status: 200,
      contentType: 'application/json',
      noRedirect: true,
      bodyIncludes: 'applinks',
    },
  },
  {
    name: 'the production host answers 404 until Play App Signing',
    host: PRODUCTION_HOST,
    path: '/.well-known/assetlinks.json',
    expect: { status: 404 },
  },
  {
    name: 'the production host answers 404 for the Apple document',
    host: PRODUCTION_HOST,
    path: '/.well-known/apple-app-site-association',
    expect: { status: 404 },
  },
  {
    name: 'an unknown host answers 404',
    host: UNKNOWN_HOST,
    path: '/.well-known/assetlinks.json',
    expect: { status: 404 },
  },
  {
    name: 'any other well-known path answers 404',
    host: STAGING_HOST,
    path: '/.well-known/nothing-here.json',
    expect: { status: 404 },
  },
  {
    name: '/personal still falls back to the app shell',
    host: STAGING_HOST,
    path: '/personal',
    expect: { status: 200, contentType: 'text/html', bodyIncludes: SHELL_MARKER },
  },
  {
    name: 'the root answers the app shell',
    host: STAGING_HOST,
    path: '/',
    expect: { status: 200 },
  },
];

/** بيشغّل أمر docker وبيرجّع نتيجته؛ المتصل هو اللي يقرّر يعني إيه فشل. */
function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
}

/** هل فيه docker daemon بيرد هنا؟ جهاز من غيره بيخطّي الفحص بدل ما يفشله. */
export function dockerAvailable() {
  return docker(['version', '--format', '{{.Server.Version}}']).status === 0;
}

/**
 * الإعداد الاصطناعي: بصمة مش شهادة ومش ممكن تكون شهادة، وTeam ID وهمي. هدفها تثبت إن
 * الملف اللي المالك يوافق عليه هو الملف اللي الـhost بيقدّمه، من غير ما تبانش شهادة
 * حقيقية في أي build.
 */
function writeSyntheticConfig(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'staging.json'),
    JSON.stringify({
      packageName: 'systems.pospay.business.staging',
      bundleId: 'systems.pospay.business.staging',
      sha256CertFingerprints: [SYNTHETIC_FINGERPRINT],
      appleTeamId: 'ABCDE12345',
      applePaths: ['/personal', '/personal/*'],
    }),
  );
  writeFileSync(
    join(dir, 'production.json'),
    JSON.stringify({
      packageName: 'systems.pospay.business',
      bundleId: 'systems.pospay.business',
      sha256CertFingerprints: [],
      appleTeamId: '',
      applePaths: ['/personal', '/personal/*'],
    }),
  );
}

/**
 * الـfixture: إعداد nginx الحقيقي، وقشرة وهمية، والمستندات اللي بيولّدها الـrenderer
 * الحقيقي من الإعداد الاصطناعي. السكربت بيمرّ على الـrenderer عشان الفحص يغطّي السلسلة
 * كلها: من الإعداد العام، لحد الرد اللي بيرجع من الـhost.
 */
function writeFixture(dir) {
  const html = join(dir, 'html');
  mkdirSync(html, { recursive: true });
  writeFileSync(join(html, 'index.html'), `<!doctype html><title>${SHELL_MARKER}</title>\n`);
  writeSyntheticConfig(join(dir, 'config'));
  renderAll(join(dir, 'config'), html);
  mkdirSync(join(dir, 'conf'), { recursive: true });
  copyFileSync(join(REPO_ROOT, 'deploy', 'pos-nginx.conf'), join(dir, 'conf', 'default.conf'));
  writeFileSync(
    join(dir, 'Dockerfile'),
    [
      `FROM ${NGINX_IMAGE}`,
      'COPY conf/default.conf /etc/nginx/conf.d/default.conf',
      'COPY --chown=nginx:nginx html/ /usr/share/nginx/html/',
      '',
    ].join('\n'),
  );
}

/** GET واحد على الحاوية، بالـhost اللي الـverifier هيسأل بيه. */
function get(port, host, path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const call = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host } },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolvePromise({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    call.on('error', rejectPromise);
    call.end();
  });
}

/** بيستنى لحد ما الحاوية تجاوب؛ الصورة جاهزة لما تفحص الصحة بتاعتها تجاوب. */
async function waitForPort(port, attempts = 40) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await get(port, STAGING_HOST, '/');
      if (response.status > 0) return true;
    } catch {
      // السيرفر لسه مش بيسمع
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  return false;
}

/** توقّع واحد على رد واحد؛ رسالة الفشل بتقول المتوقّع واللي جه. */
function evaluateResponse(name, response, expect) {
  const problems = [];
  if (expect.status !== undefined && response.status !== expect.status) {
    problems.push(`status ${response.status}, expected ${expect.status}`);
  }
  if (expect.contentType !== undefined) {
    const contentType = response.headers['content-type'] ?? '';
    if (!contentType.startsWith(expect.contentType)) {
      problems.push(`content-type ${JSON.stringify(contentType)}, expected ${expect.contentType}`);
    }
  }
  if (expect.bodyIncludes !== undefined && !response.body.includes(expect.bodyIncludes)) {
    problems.push(`the body does not contain ${JSON.stringify(expect.bodyIncludes)}`);
  }
  if (expect.bodyMatches !== undefined && !expect.bodyMatches(response.body)) {
    problems.push('the body does not match the expected document');
  }
  if (expect.noRedirect === true) {
    if (response.status >= 300 && response.status < 400) {
      problems.push(`the answer is the redirect ${response.status}`);
    }
    if (response.headers.location !== undefined) {
      problems.push('the answer carries a location header');
    }
  }
  return { name, ok: problems.length === 0, detail: problems.join('; ') };
}

/** بيبني الصورة من الـfixture ويرفعها. */
function buildFixtureImage(dir, tag) {
  const build = docker(['build', '--quiet', '-t', tag, dir]);
  if (build.status !== 0) {
    throw new Error(`the image build failed: ${build.stderr.trim() || build.stdout.trim()}`);
  }
}

/** بيشغّل الحاوية على منفذ عشوائي على 127.0.0.1 وبيرجّع رقمه. */
function startContainer(tag) {
  const run = docker(['run', '--detach', '--rm', '-p', '127.0.0.1::8080', tag]);
  if (run.status !== 0) {
    throw new Error(`the container did not start: ${run.stderr.trim()}`);
  }
  const container = run.stdout.trim();
  const portLine = docker(['port', container, '8080/tcp']).stdout.trim();
  const port = Number(portLine.split(':').pop());
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`the container has no published port: ${portLine}`);
  }
  return { container, port };
}

/**
 * بيبني الصورة، بيشغّلها، ويسأل كل سؤال. بيرجّع الأسئلة اللي اتسألت، عشان المتصل يطبعها
 * من غير ما يشغّل الحاوية تاني.
 */
export async function runSmoke({ keep = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pos-assetlinks-smoke-'));
  const tag = `pospay-pos-assetlinks-smoke:${process.pid.toString(36)}`;
  let container = '';
  const checks = [];
  try {
    writeFixture(dir);
    buildFixtureImage(dir, tag);
    const started = startContainer(tag);
    container = started.container;
    if (!(await waitForPort(started.port))) {
      throw new Error('the container never answered');
    }
    for (const entry of CHECKS) {
      const response = await get(started.port, entry.host, entry.path);
      checks.push(evaluateResponse(entry.name, response, entry.expect));
    }
  } finally {
    if (container !== '' && !keep) {
      docker(['rm', '--force', container]);
    }
    if (!keep) {
      docker(['image', 'rm', '--force', tag]);
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { ok: checks.every((entry) => entry.ok), checks };
}

export async function main(argv) {
  if (!dockerAvailable()) {
    process.stderr.write('skipped: no docker daemon answers here\n');
    process.exitCode = 3;
    return;
  }
  const report = await runSmoke({ keep: argv.includes('--keep') });
  for (const entry of report.checks) {
    console.log(
      `${entry.ok ? 'ok  ' : 'FAIL'} ${entry.name}${entry.ok ? '' : ` — ${entry.detail}`}`,
    );
  }
  if (!report.ok) {
    process.exitCode = 1;
    return;
  }
  console.log(`assetlinks image smoke: ${report.checks.length} checks passed`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`assetlinks image smoke failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
