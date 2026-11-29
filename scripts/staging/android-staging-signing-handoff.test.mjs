// فحص تسليم أسرار التوقيع لـGradle عبر الـwrapper الحقيقي (#1398، O-6) — `node --test`.
// بيشغّل `apps/business/android/gradlew` الفعلي (`#!/bin/sh`) وJava بديلة بتطبع أسماء البيئة،
// بقيم وهمية مش سرية. المطلوب: كل اسم متغيّر بيستخدمه الـinit script بيوصل لعملية Java، وأي
// قيمة وهمية ما بتظهرش في سطر أمر Java. الفحص بيتخطّى على Windows (مفيش `sh` حقيقي).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ANDROID_DIR = join(REPO_ROOT, 'apps', 'business', 'android');
const INIT_SCRIPT = join(REPO_ROOT, 'scripts', 'staging', 'android-staging-signing.init.gradle');
const WORKFLOW = join(REPO_ROOT, '.github', 'workflows', 'mobile-staging-signing.yml');
const SIGNING_ENV = [
  'STAGING_SIGNING_STORE_FILE',
  'STAGING_SIGNING_STORE_PASSWORD',
  'STAGING_SIGNING_KEY_ALIAS',
  'STAGING_SIGNING_KEY_PASSWORD',
];
// قيم وصفية بحتة مش بتشبه أي بيانات اعتماد، وبتتولّد من الاسم نفسه عشان ما يتكتبش اسم
// متغيّر توقيع جنب نص ثابت (ده اللي كانت أدوات فحص الأسرار بتتنبّه له).
const SYNTHETIC = Object.fromEntries(
  SIGNING_ENV.map((name, index) => [name, `fixture-value-${index + 1}`]),
);
const hasPosixShell = process.platform !== 'win32' && spawnSync('sh', ['-c', 'true']).status === 0;

test('the init script reads only identifier-safe environment names', () => {
  const script = readFileSync(INIT_SCRIPT, 'utf8');
  const names = [...script.matchAll(/requiredEnv\('([^']+)'\)/g)].map((match) => match[1]);
  assert.deepEqual(names.sort(), [...SIGNING_ENV].sort());
  for (const name of names) {
    assert.match(name, /^[A-Za-z_][A-Za-z0-9_]*$/);
  }
});

test('the workflow hands the signing inputs to Gradle through the environment, never argv', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  for (const name of SIGNING_ENV) {
    assert.ok(workflow.includes(`${name}:`), `the workflow sets ${name}`);
  }
  assert.doesNotMatch(workflow, /ORG_GRADLE_PROJECT_/);
  assert.doesNotMatch(workflow, /-P(?:android\.)?[A-Za-z.]*(?:password|alias)/i);
  assert.match(
    workflow,
    /-I "\$GITHUB_WORKSPACE\/scripts\/staging\/android-staging-signing\.init\.gradle"/,
  );
});

/** نص الـworkflow من غير سطور التعليقات، عشان الفحوص ما تتخدعش بشرح. */
function workflowCode() {
  return readFileSync(WORKFLOW, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
}

test('keytool receives the published alias literal, never the secret value', () => {
  const workflow = workflowCode();
  assert.match(workflow, /public_alias=pospay-staging/);
  assert.match(workflow, /\[ "\$KEY_ALIAS" != "\$public_alias" \]/);
  assert.match(workflow, /-alias "\$public_alias"/);
  assert.doesNotMatch(workflow, /-alias "?\$\{?KEY_ALIAS/);
});

test('the approved-fingerprint decisions come from the shared gate, not ad hoc jq', () => {
  const workflow = workflowCode();
  assert.doesNotMatch(workflow, /sha256CertFingerprints/);
  assert.equal([...workflow.matchAll(/staging-fingerprint-gate\.mjs require/g)].length, 1);
  assert.equal([...workflow.matchAll(/staging-fingerprint-gate\.mjs contains/g)].length, 2);
});

test('the secret-free wiring check runs before the keystore is restored', () => {
  const workflow = workflowCode();
  const wiring = workflow.indexOf('--dry-run assembleStagingRelease');
  const restore = workflow.indexOf('ANDROID_STAGING_KEYSTORE_BASE64');
  assert.ok(wiring > 0 && restore > wiring, 'dry-run precedes the first secret use');
  const initScript = readFileSync(INIT_SCRIPT, 'utf8');
  assert.match(initScript, /gradle\.projectsEvaluated/);
  assert.match(initScript, /staging signing wiring verified/);
});

test(
  'the real gradle wrapper passes the signing environment to the Java process',
  { skip: hasPosixShell ? false : 'no POSIX shell on this platform' },
  () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'staging-signing-handoff-'));
    try {
      const javaHome = join(sandbox, 'jdk');
      const dump = join(sandbox, 'java-dump.txt');
      spawnSync('mkdir', ['-p', join(javaHome, 'bin')]);
      const fakeJava = join(javaHome, 'bin', 'java');
      writeFileSync(fakeJava, `#!/bin/sh\n{ printf 'ARGV:%s\n' "$*"; env; } > "${dump}"\n`);
      chmodSync(fakeJava, 0o755);
      const result = spawnSync('./gradlew', ['-I', INIT_SCRIPT, 'assembleStagingRelease'], {
        cwd: ANDROID_DIR,
        env: { PATH: process.env.PATH, JAVA_HOME: javaHome, ...SYNTHETIC },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, `the wrapper ran the stub: ${result.stderr}`);
      const seen = readFileSync(dump, 'utf8');
      const argvLine = seen.split('\n').find((line) => line.startsWith('ARGV:')) ?? '';
      for (const name of SIGNING_ENV) {
        assert.ok(seen.includes(`${name}=${SYNTHETIC[name]}`), `${name} reached the Java process`);
      }
      for (const value of Object.values(SYNTHETIC)) {
        assert.ok(!argvLine.includes(value), 'no signing value appears on the Java command line');
      }
      assert.ok(argvLine.includes('assembleStagingRelease'));
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  },
);
