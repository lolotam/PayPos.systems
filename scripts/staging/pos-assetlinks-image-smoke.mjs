#!/usr/bin/env node
// pos-assetlinks-image-smoke — فحص صورة الـPOS لملفات ارتباط التطبيق (#1398، O-6).
// السكربت بيبني `deploy/Dockerfile.pos` الحقيقي — نفس الصورة اللي CI بينشرها على الـPOS
// host — فالبناء جواها بيشغّل نسخة الـPOS وبيشغّل الـrenderer الحقيقي، فالفحص بيغطّي
// السلسلة كلها: من الإعداد العام المراجَع، لحد الرد اللي بيرجع من الـhost. لو الـrenderer
// بطّل ينشر المستند، أو الـDockerfile بطّل ينسخه، الفحص بيفشل.
// وبعدين بيسأل الحاوية اللي شغالة نفس الأسئلة اللي بيسألها الـverifier بتاع Apple و Android:
//   - الـhost بتاع staging بيرد المستند كـJSON من غير redirect، بالبصمة المعتمدة في
//     `apps/pos/assetlinks/staging.json`؛
//   - مستند Apple غايب (مفيش Team ID لسه)، فبيرد 404 على المضيفين كلهم؛
//   - production مفيش له بصمة معتمدة، فبيرد 404؛
//   - كل مسار تاني في `/.well-known/` — و`/.well-known` من غير شرطة كمان — بيرد 404؛
//   - `/` و`/personal` لسه بيرجعوا لصفحة التطبيق.
// البصمة اللي بيتأكد منها هي البصمة العامة المعتمدة في المستودع، وهي عامة بطبيعتها —
// بتتبعت جوه كل APK متوقّع — فمفيش سر بيتنشر في الفحص ولا في الصورة.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { AssetlinksConfigError, normalizeFingerprint } from '../../apps/pos/scripts/render-assetlinks.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STAGING_HOST = 'pos.staging.pospay.systems';
const PRODUCTION_HOST = 'pos.pospay.systems';
const UNKNOWN_HOST = 'pos.example.invalid';
const STAGING_PACKAGE = 'systems.pospay.business.staging';
// مهلة الطلب: الحاوية اللي مش بترد بتوقّع الفحص، مش تعلّقه.
const REQUEST_TIMEOUT_MS = 10000;

/**
 * البصمة المعتمدة في الإعداد العام المراجَع. الفحص بيبني على البصمة دي بالظبط، فما ينفع
 * البصمة تتغيّر من غير ما الاستنظار في CI يغيّر معاها.
 */
function approvedStagingFingerprint() {
  const config = JSON.parse(
    readFileSync(join(REPO_ROOT, 'apps', 'pos', 'assetlinks', 'staging.json'), 'utf8'),
  );
  const fingerprints = config.sha256CertFingerprints ?? [];
  if (fingerprints.length === 0) {
    throw new AssetlinksConfigError('the committed staging config has no approved fingerprint');
  }
  return normalizeFingerprint(fingerprints[0]);
}

/**
 * الأسئلة بتاخد مسار وhost نصّين: أي قيمة تانية (مسار مش موجود في الإعداد مثلاً) بتترفض
 * بخطأ مُصنَّف قبل ما الحاوية تتفتح، مش بخطأ غامض جوه الطلب.
 */
function validateChecks(checks) {
  for (const entry of checks) {
    if (typeof entry.name !== 'string' || entry.name === '') {
      throw new AssetlinksConfigError('every check needs a name');
    }
    if (typeof entry.host !== 'string' || entry.host === '') {
      throw new AssetlinksConfigError(`the check ${entry.name} has no host`);
    }
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) {
      throw new AssetlinksConfigError(`the check ${entry.name} has no absolute path`);
    }
  }
}

/** بيقرا رد الـhost كـJSON، أو بيرجّع null لو الرد مش JSON أصلاً. */
function parseDocument(body) {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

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
      bodyMatches: (body, fingerprint) => {
        const document = parseDocument(body);
        const target = document?.[0]?.target;
        return (
          target?.package_name === STAGING_PACKAGE &&
          Array.isArray(target.sha256_cert_fingerprints) &&
          target.sha256_cert_fingerprints.includes(fingerprint)
        );
      },
    },
  },
  {
    name: 'the staging host answers 404 for the Apple document',
    host: STAGING_HOST,
    path: '/.well-known/apple-app-site-association',
    expect: { status: 404 },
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
    name: 'the bare well-known path answers 404',
    host: STAGING_HOST,
    path: '/.well-known',
    expect: { status: 404 },
  },
  {
    name: '/personal still falls back to the app shell',
    host: STAGING_HOST,
    path: '/personal',
    expect: { status: 200, contentType: 'text/html' },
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

/** GET واحد على الحاوية، بالـhost اللي الـverifier هيسأل بيه. */
function get(port, host, path, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolvePromise, rejectPromise) => {
    const call = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host } },
      (response) => {
        const chunks = [];
        response.on('error', rejectPromise);
        response.on('close', () => {
          if (!response.complete) rejectPromise(new Error(`incomplete response: ${host}${path}`));
        });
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
    // الطلب مربوط بمهلة: حاوية مش بترد بتوقّع الفحص بدل ما تعلّقه للأبد.
    call.setTimeout(timeoutMs, () => {
      call.destroy(new Error(`no answer within ${timeoutMs} ms: ${host}${path}`));
    });
    call.on('error', rejectPromise);
    call.end();
  });
}

/** بيستنى لحد ما الحاوية تجاوب؛ الصورة جاهزة لما تفحص الصحة بتاعتها تجاوب. */
async function waitForPort(port, attempts = 40) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await get(port, STAGING_HOST, '/', 2000);
      if (response.status > 0) return true;
    } catch {
      // السيرفر لسه مش بيسمع
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  return false;
}

/** توقّع واحد على رد واحد؛ رسالة الفشل بتقول المتوقّع واللي جه. */
function evaluateResponse(name, response, expect, fingerprint) {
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
  if (expect.bodyMatches !== undefined && !expect.bodyMatches(response.body, fingerprint)) {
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

/**
 * بيبني صورة الـPOS الحقيقية من `deploy/Dockerfile.pos` بالبناء الافتراضي (من غير build arg
 * لـAPI خاص بـstaging: الفحص بيسأل nginx عن الـhost routing مش عن origin الـAPI المدمج في
 * الـJS، وصورة staging بتتبني على main بس في ci.yml). مسار الـDockerfile مطلق، فالفحص
 * بيشتغل من أي مجلد.
 */
function buildPosImage(tag) {
  const build = docker([
    'build',
    '--quiet',
    '--file',
    join(REPO_ROOT, 'deploy', 'Dockerfile.pos'),
    '--tag',
    tag,
    REPO_ROOT,
  ]);
  if (build.status !== 0) {
    throw new Error(`the POS image build failed: ${build.stderr.trim() || build.stdout.trim()}`);
  }
}

/** بيشغّل الحاوية على منفذ عشوائي على 127.0.0.1 وبيرجّع معرّفها. */
function startContainer(tag) {
  const run = docker(['run', '--detach', '--rm', '-p', '127.0.0.1::8080', tag]);
  if (run.status !== 0) {
    throw new Error(`the container did not start: ${run.stderr.trim()}`);
  }
  return run.stdout.trim();
}

/** قراءة المنفذ بعد ما معرّف الحاوية بقى محفوظ للتنظيف. */
function publishedPort(container) {
  const result = docker(['port', container, '8080/tcp']);
  if (result.status !== 0) {
    throw new Error(`could not read the published port: ${result.stderr.trim()}`);
  }
  const portLine = result.stdout.trim();
  const port = Number(portLine.split(':').pop());
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`the container has no published port: ${portLine}`);
  }
  return port;
}

/**
 * بيبني صورة الـPOS الحقيقية، بيشغّلها، ويسأل كل سؤال. بيرجّع الأسئلة اللي اتسألت، عشان
 * المتصل يطبعها من غير ما يشغّل الحاوية تاني.
 */
export async function runSmoke({ keep = false } = {}) {
  const fingerprint = approvedStagingFingerprint();
  validateChecks(CHECKS);
  const tag = `pospay-pos-assetlinks-smoke:${process.pid.toString(36)}`;
  let container = '';
  const checks = [];
  try {
    buildPosImage(tag);
    container = startContainer(tag);
    const port = publishedPort(container);
    if (!(await waitForPort(port))) {
      throw new Error('the container never answered');
    }
    for (const entry of CHECKS) {
      const response = await get(port, entry.host, entry.path);
      checks.push(evaluateResponse(entry.name, response, entry.expect, fingerprint));
    }
  } finally {
    if (container !== '' && !keep) {
      docker(['rm', '--force', container]);
    }
    if (!keep) {
      docker(['image', 'rm', '--force', tag]);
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
