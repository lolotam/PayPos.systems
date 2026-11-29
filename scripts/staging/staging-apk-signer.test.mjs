// فحص مخرجات توقيع الـAPK على نصوص تركيبية (#1398، O-6) — `node --test`. مفيش مفتاح ولا APK
// حقيقي: البصمات أدناه قيم وهمية عامة.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalDigest, checkApkSigner, parseSignerDigests } from './staging-apk-signer.mjs';

const WORKFLOW = join(
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  '.github',
  'workflows',
  'mobile-staging-signing.yml',
);
const KEY = 'AB'.repeat(32);
const OTHER = 'CD'.repeat(32);
const lower = (hex) => hex.toLowerCase();

test('plain Signer #1 output matches (lowercase digest, no colons)', () => {
  const out = `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nSigner #1 certificate DN: CN=x\nSigner #1 certificate SHA-256 digest: ${lower(KEY)}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

test('the SDK-range signer label and colon-separated digests are understood', () => {
  const colon = KEY.replace(/../g, '$&:').slice(0, -1);
  const out = `Signer (minSdkVersion=24, maxSdkVersion=2147483647) certificate SHA-256 digest: ${colon}\r\n`;
  assert.equal(checkApkSigner(out, lower(KEY)).code, 0);
});

test('a missing digest is reported as missing, not as a mismatch', () => {
  const result = checkApkSigner('Verifies\nNumber of signers: 1\nWARNING: x\n', KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /missing signer certificate SHA-256 digest/);
  assert.doesNotMatch(result.message, /signer certificate mismatch:/);
  assert.ok(result.echo.some((line) => line.startsWith('WARNING')));
});

test('an unparsable digest is reported as unparsable', () => {
  const result = checkApkSigner('Signer #1 certificate SHA-256 digest: not-hex\n', KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

test('a different certificate is a mismatch that names both public fingerprints', () => {
  const result = checkApkSigner(`Signer #1 certificate SHA-256 digest: ${OTHER}\n`, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /signer certificate mismatch:/);
  assert.ok(result.message.includes(OTHER) && result.message.includes(KEY));
});

test('more than one distinct signer fails; repeated identical digests count as one', () => {
  const two = `Signer #1 certificate SHA-256 digest: ${KEY}\nSigner #2 certificate SHA-256 digest: ${OTHER}\n`;
  assert.match(checkApkSigner(two, KEY).message, /did not report a single signer/);
  const same = `Signer #1 certificate SHA-256 digest: ${KEY}\nSigner (minSdkVersion=24) certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(same, KEY).code, 0);
});

test('an empty or malformed expected keystore fingerprint never matches', () => {
  const out = `Signer #1 certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(out, '').code, 1);
  assert.equal(checkApkSigner(out, 'zz').code, 1);
});

test('a malformed digest line is rejected even alongside an approved digest', () => {
  const out = `Signer #1 certificate SHA-256 digest: ${KEY}\nSigner #1 certificate SHA-256 digest: invalid value\n`;
  assert.match(checkApkSigner(out, KEY).message, /unparsable/);
});

test('a declared multi-signer APK is refused even when only one digest is shown', () => {
  const out = `Number of signers: 2\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(out, KEY).message, /did not report a single signer/);
});

test('certificate metadata cannot supply a digest line', () => {
  const metadata = `Signer #1 certificate DN: CN=certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(metadata, KEY).message, /missing signer certificate/);
  const digest = `Signer #1 certificate SHA-256 digest: ${OTHER}\n`;
  assert.match(checkApkSigner(metadata + digest, KEY).message, /signer certificate mismatch/);
});

test('digest normalisation and parsing helpers', () => {
  assert.equal(canonicalDigest(' ab:cd '), 'ABCD');
  assert.deepEqual(parseSignerDigests(`x\nSigner #1 certificate SHA-256 digest: ${KEY}\n`), {
    digests: [KEY],
    malformed: 0,
  });
});

test('the workflow requires exactly one APK and delegates the signer check to the script', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  assert.match(workflow, /\$\{#apks\[@\]\}" -ne 1/);
  assert.match(workflow, /staging-apk-signer\.mjs check "\$\{KEYSTORE_SHA:-\}"/);
  assert.match(workflow, /apksigner" verify -v --print-certs/);
});
