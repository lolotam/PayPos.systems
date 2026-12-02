// فحص مخرجات توقيع الـAPK على نصوص تركيبية (#1398، O-6) — `node --test`. مفيش مفتاح ولا APK
// حقيقي: البصمات أدناه قيم وهمية عامة.
//
// ملاحظة على الشكل (#1398، O-6): `apksigner` غيّر شكل سطر الشهادة بين إصدارات أدوات
// البناء. `build-tools 35.0.1` بيطبع `Signer #1 certificate SHA-256 digest: …`، و
// `build-tools 37.0.0` بيطبع `V2 Signer: certificate SHA-256 digest: …`.
// أول تسعة أسطر تحت ثابتة verbatim من لوج شغلانة `main` (46279946011 / job 141399607421)،
// سطر SHA-256 أدناه من `apksigner verify -v --print-certs --max-sdk-version 27 F-Droid.apk`.
// SHA-256 للـ APK العام: DAC55A0D17B1EDF7E7286B48CFBD70C7C52FBB32A00AF062C68830A437C47959
// SHA-256 لـ apksigner.jar: 2DEFAD215D7FF52968A409CDE528CDAEF7918B115E276B8E3378CA7A178E4180

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalDigest,
  checkApkSigner,
  diagnosticLines,
  parseSignerDigests,
} from './staging-apk-signer.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const WORKFLOW = join(
  resolve(SCRIPT_DIR, '..', '..'),
  '.github',
  'workflows',
  'mobile-staging-signing.yml',
);
const SCRIPT = join(SCRIPT_DIR, 'staging-apk-signer.mjs');
const DIAGNOSTIC_LIMIT_FOR_TEST = 64 * 1024;
const KEY = 'AB'.repeat(32);
const OTHER = 'CD'.repeat(32);
const lower = (hex) => hex.toLowerCase();

// أول تسعة أسطر من مخرجات `apksigner` 37.0.0 verbatim: خلاصة التحقق بتقول إن النسخة موقّعة
// بمخطط v2 بس وبتوقيع واحد، ومفيهاش أي سطر شهادة — وده بالظبط اللي شفته الشغلانة.
const V2_ONLY_SUMMARY = `Verifies
Verified using v1 scheme (JAR signing): false
Verified using v2 scheme (APK Signature Scheme v2): true
Verified using v3 scheme (APK Signature Scheme v3): false
Verified using v3.1 scheme (APK Signature Scheme v3.1): false
Verified using v3.2 scheme (APK Signature Scheme v3.2): false
Verified using v4 scheme (APK Signature Scheme v4): false
Verified for SourceStamp: false
Number of signers: 1
`;

test('Build Tools 37 reads the captured public APK certificate digest', () => {
  const digest = '43238d512c1e5eb2d6569f4a3afbf5523418b82e0a3ed1552770abb9a9c9ccab';
  const output = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${digest}\n`;
  assert.equal(checkApkSigner(output, digest).apkDigest, digest.toUpperCase());
});

// مخرجات `apksigner` 37.0.0 الحقيقية على `F-Droid.apk` عام: verbatim من
// `java -jar apksigner.jar verify -v --print-certs --max-sdk-version 27 F-Droid.apk`
// (من غير توقيع ولا مفاتيح). الأسطر فيها CRLF، زي ما الأداة بتطبع على ويندوز، والشهادة
// عامة من F-Droid: الاسم في الـDN عام كمان.
const REAL_BUILD_TOOLS_37_OUTPUT = [
  'Verifies',
  'Verified using v1 scheme (JAR signing): false',
  'Verified using v2 scheme (APK Signature Scheme v2): true',
  'Verified using v3 scheme (APK Signature Scheme v3): false',
  'Verified using v3.1 scheme (APK Signature Scheme v3.1): false',
  'Verified using v3.2 scheme (APK Signature Scheme v3.2): false',
  'Verified using v4 scheme (APK Signature Scheme v4): false',
  'Verified for SourceStamp: false',
  'Number of signers: 1',
  'V2 Signer: certificate DN: CN=Ciaran Gultnieks, OU=Unknown, O=Unknown, L=Wetherby, ST=Unknown, C=UK',
  'V2 Signer: certificate SHA-256 digest: 43238d512c1e5eb2d6569f4a3afbf5523418b82e0a3ed1552770abb9a9c9ccab',
  'V2 Signer: certificate SHA-1 digest: 05f2e65928088981b317fc9a6dbfe04b0fa13b4e',
  'V2 Signer: certificate MD5 digest: 17c55c628056e193e95644e989792786',
  'V2 Signer: key algorithm: RSA',
  'V2 Signer: key size (bits): 2048',
  'V2 Signer: public key SHA-256 digest: e3d2cc87a245da2e84d4fb71e527c164e084d48bccf76ffad46ad17f1bfde388',
  'V2 Signer: public key SHA-1 digest: 26ef7882633282a9b04688178ee7f372fbec7c3d',
  'V2 Signer: public key MD5 digest: 9225fccafb33b605a86cfc09d7f38ec6',
  'WARNING: APK Signature Scheme v2 signer #1: APK Signature Scheme v2 signer: 0 references unknown APK signature scheme ID: 3',
].join('\r\n');
const REAL_BUILD_TOOLS_37_DIGEST =
  '43238d512c1e5eb2d6569f4a3afbf5523418b82e0a3ed1552770abb9a9c9ccab';

test('the captured build-tools 37 output is accepted, in CRLF records and in mixed ones', () => {
  const mixed = REAL_BUILD_TOOLS_37_OUTPUT.split('\r\n')
    .map((line, index) => (index % 2 === 0 ? `${line}\r\n` : `${line}\n`))
    .join('');
  for (const output of [REAL_BUILD_TOOLS_37_OUTPUT, mixed]) {
    const result = checkApkSigner(output, REAL_BUILD_TOOLS_37_DIGEST);
    assert.equal(result.code, 0);
    assert.equal(result.apkDigest, REAL_BUILD_TOOLS_37_DIGEST.toUpperCase());
  }
});

// سطور الشهادة بالشكل الحقيقي لأداة 37.0.0: اسم المخطط قبل كل سطر. اسم الـDN والبصمات
// التانية هنا وهمية (الشكل هو المطلوب في الفحص، مش القيمة). بصمات المفتاح العام موجودة
// في مخرجات `apksigner` الحقيقية، وهي بيانات مرافقة: مش بصمة الشهادة.
const v2SignerLines = (digest) => `V2 Signer: certificate DN: CN=staging test certificate
V2 Signer: certificate SHA-256 digest: ${digest}
V2 Signer: certificate SHA-1 digest: ${'EF'.repeat(20)}
V2 Signer: certificate MD5 digest: ${'CD'.repeat(16)}
V2 Signer: key algorithm: RSA
V2 Signer: key size (bits): 2048
V2 Signer: public key SHA-256 digest: ${'12'.repeat(32)}
V2 Signer: public key SHA-1 digest: ${'34'.repeat(20)}
V2 Signer: public key MD5 digest: ${'56'.repeat(16)}
`;

test('plain Signer #1 output matches (lowercase digest, no colons)', () => {
  const out = `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nSigner #1 certificate DN: CN=x\nSigner #1 certificate SHA-256 digest: ${lower(KEY)}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

test('the SDK-range signer label and colon-separated digests are understood', () => {
  const colon = KEY.replace(/../g, '$&:').slice(0, -1);
  const out = `Number of signers: 1\r\nSigner (minSdkVersion=24, maxSdkVersion=2147483647) certificate SHA-256 digest: ${colon}\r\n`;
  assert.equal(checkApkSigner(out, lower(KEY)).code, 0);
});

test('the real build-tools 37 v2-only output is understood', () => {
  const result = checkApkSigner(V2_ONLY_SUMMARY + v2SignerLines(lower(KEY)), KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

test('the scheme-prefixed signer labels of build-tools 37 are understood', () => {
  for (const label of [
    'V2 Signer:',
    'V3.0 Signer:',
    'V3.1 Signer:',
    'V3.2 Hybrid Classical Signer:',
    'V3.2 Hybrid PQC Signer:',
  ]) {
    const out = `${V2_ONLY_SUMMARY}${label} certificate SHA-256 digest: ${lower(KEY)}\n`;
    assert.equal(checkApkSigner(out, KEY).code, 0, `${label} should be understood`);
  }
});

// `apksigner` بيفصل حقول سطر الشهادة بتبويب في بعض الإصدارات، والفحص القديم كان
// بيسيب السطر التاب مش مقروء خالص: بصمة مغلقة كانت بتعدي من غير ما تتحسب.
test('a tab-delimited signer certificate row is read as the signer digest', () => {
  const out = `${V2_ONLY_SUMMARY}V2 Signer:\tcertificate SHA-256 digest:\t${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

// اسم الحقل الموثّق بيقبل أي مسافة أفقية بين كلماته (مسافة أو تاب)، واسم الخوارزمية
// بيفضل بالشكل الموثّق بالظبط.
test('a digest field with horizontal whitespace between its tokens is the signer digest', () => {
  const rows = [
    `V2 Signer: certificate\tSHA-256\tdigest:\t${KEY}`,
    `V2 Signer: certificate  SHA-256  digest:  ${KEY}`,
  ];
  for (const row of rows) {
    const result = checkApkSigner(`${V2_ONLY_SUMMARY}${row}\n`, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
});

// بصمة المفتاح العام بيانات مرافقة: فاصلها بين `public` و`key` مسافة أفقية زي أي
// فاصل تاني، والسطر بيضل مرافقة مش دليل توقيع.
test('a public key row with horizontal whitespace between its tokens stays ancillary', () => {
  const rows = [
    `V2 Signer: public\tkey SHA-256 digest: ${OTHER}`,
    `V2 Signer: public  key  SHA-256 digest: ${OTHER}`,
  ];
  for (const row of rows) {
    const out = `${V2_ONLY_SUMMARY}${row}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
});

// سطر مفتاح عام فاصله مش موثّق (عمود رأسي) لازم يتشخّص كسطر بصمة ويرفض، مش يتجاهَل
// ويفوت الفحص جنب سطر صحيح.
test('a malformed public key digest row is refused instead of skipped', () => {
  const row = `V2 Signer: public\u000bkey SHA-256 digest: ${OTHER}`;
  const out = `${V2_ONLY_SUMMARY}${row}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

test('a tab-delimited conflicting digest is refused next to the approved one', () => {
  const out = `${V2_ONLY_SUMMARY}V2 Signer:\tcertificate SHA-256 digest:\t${OTHER}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /expected exactly one signer certificate, found 2 distinct/);
});

// الفحص على مخرجات فاضية كبيرة لازم يبقى خطّي في عدد السطور. الـbaseline هو الفحص نفسه
// على خُمس الحجم في نفس الجولة على نفس الـrunner، والحكم على الـratio بس: مفيش حدّ ثابت
// بالمللي ثانية، لأن حدّ كده بيقع على أي runner مزدحم من غير سبب (PP-165).
//
// الـbaseline بنفس المحلّل مقصود: هو اللي بيكشف الارتداد التربيعي. المقاس 20 سطر
// والسماح line-linear، فمحلّل تربيعي بياخد 400 مرة الـbaseline والبوابة بترفضه. إبطاء
// ثابت في كل سطر مش حاجة البوابة دي بتقيسها، وقياسه كان بيحتاج محلّل تاني في الشجرة
// (نسخة أقدم) كمرجع ثابت؛ الحكم المسموح هو النسبة في نفس الجولة على نفس الـrunner
// (CLAUDE.md §9).
const BASELINE_LINES = 4000;
const LARGE_LINES = 80000;
const PERF_ROUNDS = 5;

const measureCheck = (output) => {
  const startedAt = process.hrtime.bigint();
  const result = checkApkSigner(output, KEY);
  return { result, elapsedMs: Number(process.hrtime.bigint() - startedAt) / 1e6 };
};

const median = (values) => [...values].sort((left, right) => left - right)[values.length >> 1];

test('a large blank output counts every physical blank record and runs without a fixed cutoff', () => {
  const baselineOutput = '\n'.repeat(BASELINE_LINES);
  const largeOutput = '\n'.repeat(LARGE_LINES);
  const baselineTimes = [];
  const largeTimes = [];
  for (let round = 0; round < PERF_ROUNDS; round += 1) {
    // الترتيب بيتبادل كل جولة، عشان سخونة الـrunner ما تميلش لطرف واحد.
    const baselineFirst = round % 2 === 0;
    const first = baselineFirst ? measureCheck(baselineOutput) : measureCheck(largeOutput);
    const second = baselineFirst ? measureCheck(largeOutput) : measureCheck(baselineOutput);
    const baseline = baselineFirst ? first : second;
    const large = baselineFirst ? second : first;
    assert.equal(large.result.code, 1);
    assert.match(large.result.message, /unparsable/);
    baselineTimes.push(baseline.elapsedMs);
    largeTimes.push(large.elapsedMs);
  }
  const sizeRatio = LARGE_LINES / BASELINE_LINES;
  const allowedMs = median(baselineTimes) * sizeRatio * 2 + 50;
  assert.ok(
    median(largeTimes) <= allowedMs,
    `checking ${LARGE_LINES} blank lines took ${median(largeTimes).toFixed(1)}ms against a ${median(baselineTimes).toFixed(1)}ms baseline (allowed ${allowedMs.toFixed(1)}ms)`,
  );
});

test('the source stamp certificate is not the APK signer', () => {
  const out = `${V2_ONLY_SUMMARY}Source Stamp Signer: certificate SHA-256 digest: ${OTHER}\n${v2SignerLines(KEY)}`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
  assert.equal(
    checkApkSigner(out.replace('Source Stamp Signer:', 'Source Stamp Signer'), KEY).code,
    0,
  );
});

test('scheme-prefixed digests require a known label and one declared signer', () => {
  const digestLine = `V2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  for (const output of [digestLine, `Number of signers: 2\n${digestLine}`]) {
    assert.match(checkApkSigner(output, KEY).message, /did not report a single signer/);
  }
  const unknown = `Undocumented Signer: certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(V2_ONLY_SUMMARY + digestLine + unknown, KEY).code, 1);
  const qualified = `V3.2 (SDK 37) Signer: certificate SHA-256 digest: ${OTHER}\n`;
  assert.equal(checkApkSigner(V2_ONLY_SUMMARY + digestLine + qualified, KEY).code, 1);
});

test('a missing digest is reported as missing, not as a mismatch', () => {
  const result = checkApkSigner('Verifies\nNumber of signers: 1\nWARNING: x\n', KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /missing signer certificate SHA-256 digest/);
  assert.doesNotMatch(result.message, /signer certificate mismatch:/);
  assert.ok(result.diagnostic.some((line) => line.startsWith('WARNING')));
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

test('two scheme signers with different certificates are refused', () => {
  const two = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${KEY}\nV3.0 Signer: certificate SHA-256 digest: ${OTHER}\n`;
  assert.match(
    checkApkSigner(two, KEY).message,
    /expected exactly one signer certificate, found 2 distinct/,
  );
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

test('a clean certificate DN row is ancillary and supplies no digest', () => {
  const metadata = `Signer #1 certificate DN: CN=staging test certificate\n`;
  assert.match(checkApkSigner(metadata, KEY).message, /missing signer certificate/);
  const digest = `Signer #1 certificate SHA-256 digest: ${OTHER}\n`;
  assert.match(checkApkSigner(metadata + digest, KEY).message, /signer certificate mismatch/);
});

// سطر الـDN اللي فيه نص بصمة جوه مش سطر موثّق: الفحص بيرفضه بدل ما يتجاهله، عشان
// سطر بصمة ما يفوتش الفحص جنب سطر صحيح.
test('certificate metadata cannot supply a digest line', () => {
  const metadata = `Signer #1 certificate DN: CN=certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(metadata, KEY).message, /unparsable/);
  const digest = `Signer #1 certificate SHA-256 digest: ${OTHER}\n`;
  assert.match(checkApkSigner(metadata + digest, KEY).message, /unparsable/);
});

test('the scheme-prefixed certificate metadata cannot supply a digest line either', () => {
  const metadata = `V2 Signer: certificate DN: CN=certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(metadata, KEY).message, /unparsable/);
});

// اسم DN عادي فيه كلمتَي `certificate` و`digest` (زي `CN=Certificate Digest Service`)
// مش حقل بصمة: لازم يبقى بيانات مرافقة، والفحص ما يرفضش APK سليم. ملاحظات المراجعة
// على #1428 (MergePilot 4733572526 و 4733572532): الفاصل هو النقطتان بعد `digest` مع
// اسم خوارزمية قبلها، فالنص اللي مفيهوش خوارزمية يفضل مرافقة تحت كل أسماء الموقّعين.
test('an ordinary DN that mentions a digest stays ancillary', () => {
  const rows = [
    'V2 Signer: certificate DN: CN=Certificate Digest Service',
    'Source Stamp Signer: certificate DN: CN=Certificate Digest Service',
    'Signer #1 certificate DN: CN=Certificate Digest Service',
    'Signer #1 certificate DN: CN=Certificate Digest: Service',
    'V2 Signer: certificate DN: CN=Certificate Digest: Service',
    'Source Stamp Signer: certificate DN: CN=Certificate Digest: Service',
    'V2 Signer: certificate DN: CN=Certificate Digest\\, Services',
  ];
  for (const row of rows) {
    const out = `${V2_ONLY_SUMMARY}${row}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
});

// ملاحظات المراجعة على #1428 (MergePilot 4733631733): الموضوع والفاصل لازم يكونوا في
// نفس الحقل من حقول الـDN. الموضوع في `CN` والفاصل في `OU` مش حقل واحد، فمش حقل
// مدسوس: `CN=Certificate Services, OU=Digest: Operations` اسم عادي، والفحص ما يرفضش
// APK سليم.
test('a DN whose subject and digest word sit in different attributes stays ancillary', () => {
  const rows = [
    'V2 Signer: certificate DN: CN=Certificate Services, OU=Digest: Operations',
    'Source Stamp Signer: certificate DN: CN=Certificate Services, OU=Digest: Operations',
    'Signer #1 certificate DN: CN=Certificate Services, OU=Digest: Operations',
    'V2 Signer: certificate DN: OU=Digest: Operations, CN=Certificate Services',
    'Source Stamp Signer: certificate DN: OU=Digest Operations, CN=Certificate Services',
  ];
  for (const row of rows) {
    const out = `${V2_ONLY_SUMMARY}${row}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
});

// الفاصل المهرّب (اللي بعده backslash) مش فاصل بين حقول الـDN: الحقل المدسوس اللي
// جوه حقل واحد لسه حقل مدسوس، والفاصل المهرّب بين الكلمتين العاديتين ما بيعملش حقل.
test('an escaped DN separator does not split the certificate attribute', () => {
  const fields = [
    'CN=Certificate\\, SHA-256 digest: garbage',
    'CN=certificate\\, SHA-256 digest: garbage',
  ];
  for (const field of fields) {
    const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, field);
    assert.match(result.message, /unparsable/, field);
  }
});

// حقل بصمة مدسوس جوّه الـDN: موضوع (شهادة أو مفتاح عام) واسم خوارزمية وكلمة
// `digest`، كلهم جوّه نفس الحقل. أي اسم خوارزمية (موثّق أو مش موثّق) وأي فاصل بين
// الكلمات (مش موثّق أو مش) هو حقل بصمة، فالسطر يترفض بدل ما يعدّي جنب سطر صحيح.
test('a DN with a malformed embedded digest field is refused', () => {
  const rows = [
    'Signer #1 certificate DN: CN=x certificate SHA 256 digest: garbage',
    'Signer #1 certificate DN: CN=x certificate SHA256 digest: garbage',
    'Signer #1 certificate DN: CN=x certificate\u000bSHA-256\u000bdigest: garbage',
    'Signer #1 certificate DN: CN=x public key SHA 256 digest: garbage',
  ];
  for (const row of rows) {
    const out = `${row}\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/, row);
  }
});

// نفس الحقل المدسوس تحت اسم شهادة source stamp: لازم يترفض زي ما يترفض تحت اسم
// موقّع التطبيق، ومحدش يعدّي جنبه سطر صحيح.
test('a source stamp DN with a malformed embedded digest field is refused', () => {
  const rows = [
    'Source Stamp Signer: certificate DN: CN=x certificate SHA 256 digest: garbage',
    'Source Stamp Signer: certificate DN: CN=x certificate\u000bSHA-256\u000bdigest: garbage',
  ];
  for (const row of rows) {
    const out = `${row}\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/, row);
  }
});

// GR-001: الحقل المدسوس بيفضح نفسه باسم الخوارزمية اللي قبل `digest`، فالفاصل بعد
// `digest` مش شرط: نقطتين، `=`، ولا فاصل خالص — كلهم لازم يترفضوا تحت اسم موقّع
// التطبيق وشهادة source stamp.
test('an embedded digest field with a malformed delimiter is refused', () => {
  const fields = [
    'CN=x certificate SHA-256 digest',
    'CN=x certificate SHA-256 digest=',
    'CN=x certificate SHA-256 digest\u000b:',
  ];
  for (const label of ['V2 Signer:', 'Source Stamp Signer:']) {
    for (const field of fields) {
      const out = `${V2_ONLY_SUMMARY}${label} certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
      const result = checkApkSigner(out, KEY);
      assert.equal(result.code, 1, `${label} ${field}`);
      assert.match(result.message, /unparsable/, `${label} ${field}`);
    }
  }
});

// سطر بصمة تحت اسم source stamp بفاصل مش موثّق (عمود رأسي): شكله بصمة بس مش
// موثّقة، فالفحص يرفضه بدل ما يعدّي جنب سطر صحيح.
test('a source stamp digest row with malformed separators is refused', () => {
  const rows = [
    'Source Stamp Signer: certificate\u000bSHA-256\u000bdigest: garbage',
    'Source Stamp Signer: certificate SHA 256 digest: garbage',
  ];
  for (const row of rows) {
    const out = `${row}\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/, row);
  }
});

// نفس الـDN المدسوس تحت اسم شهادة source stamp: لازم يترفض زي ما يترفض تحت اسم
// موقّع التطبيق، ومحدش يعدّي جنبه سطر صحيح.
test('a source stamp DN with an injected digest field is refused', () => {
  const out = `${V2_ONLY_SUMMARY}Source Stamp Signer: certificate DN: CN=certificate SHA-256 digest: ${OTHER}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

// سطر فيه أكتر من حقل بصمة: مرفوض، حتى لو أول حقل SHA-1 والسطر كله سليم.
test('a second digest field on the same row is refused', () => {
  const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-1 digest: ${'EF'.repeat(20)} certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

// الفاصل القريب من الشكل الموثّق (مسافة قبل النقطتين، فاصل ناقص، تاب رأسي) بيترفض:
// السطر شكله بصمة، بس موثّقش، فالفحص ما يعدّيهوش.
test('a near-miss separator around the digest field is refused', () => {
  const rows = [
    `V2 Signer: certificate SHA-256 digest : ${KEY}`,
    `V2 Signer: certificate SHA-256digest: ${KEY}`,
    `V2 Signer: certificate\u000bSHA-256 digest: ${KEY}`,
  ];
  for (const row of rows) {
    const result = checkApkSigner(`${V2_ONLY_SUMMARY}${row}\n`, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/);
  }
});

// تطبيع اسم الخوارزمية كان بيشيل كل محرف مش alphanum، فكان `SHA256` و`SHA 256`
// بيتحسبوا `SHA-256`. دلوقتي الاسم بيتقارن بالشكل الموثّق بالظبط.
test('an undocumented algorithm spelling is refused', () => {
  const rows = [
    `V2 Signer: certificate SHA256 digest: ${KEY}`,
    `V2 Signer: certificate SHA_256 digest: ${KEY}`,
    `V2 Signer: certificate sha 256 digest: ${KEY}`,
  ];
  for (const row of rows) {
    const result = checkApkSigner(`${V2_ONLY_SUMMARY}${row}\n`, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/);
  }
});

// أسماء الحقول بتتطابق بحالة الحروف زي ما اتشافت في مخرجات حقيقية؛ قيمة الـhex بس بتقبل
// الحرفين.
test('field names match the observed casing and only the hex value is case-insensitive', () => {
  const accepted = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${lower(KEY)}\n`;
  assert.equal(checkApkSigner(accepted, KEY).apkDigest, KEY);
  for (const row of [
    `V2 Signer: certificate sha-256 digest: ${KEY}`,
    `V2 Signer: Certificate SHA-256 Digest: ${KEY}`,
    `v2 signer: certificate SHA-256 digest: ${KEY}`,
  ]) {
    const result = checkApkSigner(`${V2_ONLY_SUMMARY}${row}\n`, KEY);
    assert.equal(result.code, 1, row);
    assert.match(result.message, /unparsable/, row);
  }
  const lowerCount = `number of signers: 1\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(lowerCount, KEY).code, 1);
});

// سطر بصمة باسم موقّع مش موثّق لازم يترفض حتى لو بصمته هي المعتمدة: الدليل لازم
// ييجي منEvidence موثّق، مش من سطر مش معروف.
test('an unknown certificate digest row beside an approved row is refused', () => {
  const out = `${V2_ONLY_SUMMARY}Undocumented Signer: certificate SHA-256 digest: ${OTHER}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

// بصمة المفتاح العام بيانات مرافقة: موجودة في مخرجات `apksigner` الحقيقية ومش
// بتتحسب بصمة توقيع التطبيق.
test('the public key digest is ancillary and never the signer evidence', () => {
  const out = `${V2_ONLY_SUMMARY}V2 Signer: public key SHA-256 digest: ${OTHER}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

// حدود السطر هي LF وCRLF بس: الـCR لوحده بيفضل جوّه السطر، فما يقدرش يدخّل سطر
// توقيع تاني ولا يعدّل عدّاد الموقّعين.
test('a bare carriage return stays inside one record', () => {
  const out = `Number of signers: 1\rV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /did not report a single signer/);
  assert.equal(result.diagnostic.length, 1);
  assert.match(result.diagnostic[0], /\\x0d/);
});

test('the count and the digest rows share one horizontal whitespace rule', () => {
  const out = `Number of signers:\t1\nV2 Signer:\tcertificate SHA-256 digest:\t${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 0);
  assert.equal(result.apkDigest, KEY);
});

// اسم سطر العدّاد بيقبل أي مسافة أفقية بين كلماته، زي اسم الحقل الموثّق: تاب بين
// `Number` و`of` بيخلي السطر يتقرا عدّاد، مش سطر تالف.
test('a signer count with horizontal whitespace inside its label is read', () => {
  const rows = ['Number\tof signers: 1', 'Number  of  signers: 1'];
  for (const row of rows) {
    const out = `${row}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
});

// عدّاد بيقول `2` لازم يرفض حتى لو الفاصل جوه اسم العدّاد تاب: العدّاد المعلن لازم
// يتقرا، مش يختفي.
test('a signer count with an internal tab that declares more than one signer is refused', () => {
  const out = `Number\tof signers: 2\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /did not report a single signer/);
});

// سطر عدّاد فاصله مش أفقي جوه الاسم (عمود رأسي) سطر تالف: بيتشخّص وبيرفض، ما
// بيختفيش من الفحص.
test('a signer count with a malformed separator inside its label is refused', () => {
  const out = `Number\u000bof signers: 1\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /did not report a single signer/);
});

test('a vertical tab is refused in the count and in the digest row', () => {
  const cases = [
    {
      output: `Number of signers:\u000b1\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
      message: /did not report a single signer/,
    },
    {
      output: `Number of signers: 1\n\u000bV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
      message: /unparsable/,
    },
  ];
  for (const { output, message } of cases) {
    const result = checkApkSigner(output, KEY);
    assert.equal(result.code, 1, output);
    assert.match(result.message, message);
  }
});

test('an unreadable signer count is refused', () => {
  const out = `Number of signers: many\nSigner #1 certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(out, KEY).message, /did not report a single signer/);
});

// سطر عدّاد بمسافة بادئة مش موثّقة هو سطر تالف مش سطر غايب: الفحص بيرفض بدل ما
// يتجاهله ويسيب التوقيع يعدّي.
test('a signer count with malformed leading whitespace is refused', () => {
  const cases = [
    `\u000bNumber of signers: 1\nSigner #1 certificate SHA-256 digest: ${KEY}\n`,
    `Number of signers: 1\n\u000bNumber of signers: 2\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
  ];
  for (const output of cases) {
    const result = checkApkSigner(output, KEY);
    assert.equal(result.code, 1, output);
    assert.match(result.message, /did not report a single signer/);
  }
});

// GR-003: سطر عدّاد فاصله مش موثّق (مسافة قبل النقطتين) سطر تالف مش سطر غايب:
// بيتشخّص وبيرفض حتى لو فيه عدّاد صحيح جنبه، عشان ما يختفيش من الفحص ويسيب عدّاد
// تاني يعدّي.
test('a malformed signer count beside a valid count is refused', () => {
  const outputs = [
    `Number of signers: 1\nNumber of signers : 2\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
    `Number of signers: 1\nNumber of signers\t: 2\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
    `Number of signers: 1\nNumber of signers\u000b: 2\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`,
    `Number of signers : 2\nSigner #1 certificate SHA-256 digest: ${KEY}\n`,
  ];
  for (const output of outputs) {
    const result = checkApkSigner(output, KEY);
    assert.equal(result.code, 1, output);
    assert.match(result.message, /did not report a single signer/, output);
  }
});

// #1431: لغة المخرجات المدعومة. كل سطر مش فاضي سجل موثّق أو سجل تالف، مفيش سطر "مش
// شبه بصمة" بيتجاهل.
test('an unknown record is refused even beside the approved digest', () => {
  const records = [
    'Surprise: something new',
    'Signer #1 certificate fingerprint: abc',
    'V2 Signer: certificate DN CN=x',
    'Number of signers',
    'ERROR: DOES NOT VERIFY',
    '\u000bVerifies',
  ];
  for (const record of records) {
    const out = `${V2_ONLY_SUMMARY}${record}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, record);
    assert.match(result.message, /unparsable|single signer/, record);
  }
});

test('the verifier summary records and warnings are recognised', () => {
  const out = `${REAL_BUILD_TOOLS_37_OUTPUT}\r\nWARNING: Number of signers: 7 certificate SHA-256 digest: ${OTHER}\r\n\r\n`;
  const result = checkApkSigner(out, REAL_BUILD_TOOLS_37_DIGEST);
  assert.equal(result.code, 0);
});

test('a summary record with a wrong shape is an unknown record', () => {
  const records = [
    'Verified using v2 scheme (APK Signature Scheme v2): maybe',
    'Verified for SourceStamp: yes',
    'Verifies fine',
  ];
  for (const record of records) {
    const out = `${V2_ONLY_SUMMARY}${record}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    assert.match(checkApkSigner(out, KEY).message, /unparsable/, record);
  }
});

// عدّاد الموقّعين اللي نقطتيه ناقصة أو مبدّلة مرفوض: مش بيختفي ويسيب عدّاد تاني يعدّي.
test('a signer count with a missing or replaced colon is refused', () => {
  const counts = [
    'Number of signers 2',
    'Number of signers= 2',
    'Number of signers; 2',
    'Number of signers - 2',
    'Number of signers 1',
    'Number of signers. 1',
  ];
  for (const count of counts) {
    for (const prefix of ['Number of signers: 1\n', '']) {
      const out = `${V2_ONLY_SUMMARY.replace('Number of signers: 1\n', '')}${prefix}${count}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
      const result = checkApkSigner(out, KEY);
      assert.equal(result.code, 1, count);
      assert.match(result.message, /did not report a single signer/, count);
    }
  }
});

// اسم هاش بحروف بس (من غير رقم) جوّه الـDN كان بيعدّي كنص عادي. دلوقتي أي اسم هاش
// معروف قبل `digest` جوّه نفس الحقل بيرفض، والاسم العادي اللي فيه رقم بيفضل مقبول.
test('an alphabetic digest algorithm inside a DN is refused', () => {
  const fields = [
    `CN=x certificate BLAKE2b digest: ${OTHER}`,
    'CN=x certificate BLAKE2b digest',
    'CN=x certificate\u000bBLAKE3\u000bdigest=',
    'CN=x public key RIPEMD160 digest: y',
    'CN=x certificate SHA3 256 digest',
    'CN=x certificate SM3 digest',
  ];
  for (const label of ['Signer #1', 'V2 Signer:', 'Source Stamp Signer:']) {
    for (const field of fields) {
      const out = `${V2_ONLY_SUMMARY}${label} certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
      const result = checkApkSigner(out, KEY);
      assert.equal(result.code, 1, `${label} ${field}`);
      assert.match(result.message, /unparsable/, `${label} ${field}`);
    }
  }
});

test('two signers are refused with a BLAKE-like name in the other DN or a declared count of two', () => {
  const numbered = [
    'Number of signers: 2',
    `Signer #1 certificate DN: CN=a`,
    `Signer #1 certificate SHA-256 digest: ${KEY}`,
    `Signer #2 certificate DN: CN=b certificate BLAKE2b digest: ${KEY}`,
    `Signer #2 certificate SHA-256 digest: ${OTHER}`,
  ].join('\n');
  const scheme = [
    V2_ONLY_SUMMARY.replace('signers: 1', 'signers: 2').trimEnd(),
    `V2 Signer: certificate SHA-256 digest: ${KEY}`,
    `V3.1 Signer: certificate DN: CN=b certificate BLAKE2b digest: ${KEY}`,
    `V3.1 Signer: certificate SHA-256 digest: ${OTHER}`,
  ].join('\n');
  for (const output of [numbered, scheme]) {
    assert.equal(checkApkSigner(`${output}\n`, KEY).code, 1);
    assert.equal(checkApkSigner(`${output}\n`, OTHER).code, 1);
  }
});

// نص عادي فيه أرقام (`Tier 2`, `Level2`) مش اسم خوارزمية، والـAPK السليم ما يترفضش.
test('ordinary and numbered DN prose, including bare hash-like names, stays ancillary', () => {
  const fields = [
    'CN=Certificate Tier 2 Digest Services',
    'CN=Certificate Level2 Digest',
    'CN=Public Key Region 3 Digest Office',
    'CN=Signer 2 Certificate 3 Digest',
    'CN=Certificate Services Digest',
    'O=Certificate 2 Digest: Operations',
    'CN=Certificate Blake Digest',
    'CN=Gost Certificate Digest Services',
    'CN=Certificate Tiger Digest',
    'CN=Certificate Whirlpool Digest Office',
    'CN="Certificate Tiger Digest, Digest: Operations"',
    'CN=Public Key Sha Digest',
  ];
  for (const label of ['Signer #1', 'V2 Signer:', 'Source Stamp Signer:']) {
    for (const field of fields) {
      const out = `${V2_ONLY_SUMMARY}${label} certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
      const result = checkApkSigner(out, KEY);
      assert.equal(result.code, 0, `${label} ${field}`);
      assert.equal(result.apkDigest, KEY, `${label} ${field}`);
    }
  }
});

// الـDN بيتفك لحقوله: قيمة مقتبسة فيها فاصلة وDN معقّد من مخرجات حقيقية بيعدّوا، والـDN
// اللي مش `type=value` بيرفض.
test('a structured DN is parsed and an unstructured one is refused', () => {
  const accepted = [
    'CN="Foo, Inc.", O=Example',
    'CN=a\\, b+OU=c, C=KW',
    'OID.2.5.4.5=#04033132 33, CN=x',
    'CN=Ciaran Gultnieks, OU=Unknown, O=Unknown, L=Wetherby, ST=Unknown, C=UK',
    '',
  ];
  const refused = [
    'not a distinguished name',
    'CN=a, , C=b',
    'CN="open, C=b',
    'CN=x\\',
    '=x',
    'CN=a, junk',
  ];
  for (const field of accepted) {
    const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    assert.equal(checkApkSigner(out, KEY).code, 0, field);
  }
  for (const field of refused) {
    const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, field);
    assert.match(result.message, /unparsable/, field);
  }
});

// تكرار كلمة `digest` ما بيعيدش مسح اللي قبلها: السطر المتكرّر بيتحكم عليه صح، والزمن
// بيتحكم عليه بالنسبة لنفس الشغل في نفس الجولة (PP-165): نسبة بس، من غير حد ثابت.
test('repeated digest tokens are judged correctly and in linear time', () => {
  const prose = `CN=certificate ${'digest '.repeat(500)}`.trimEnd();
  const injected = `CN=certificate SHA256 ${'digest '.repeat(500)}`.trimEnd();
  const wrapped = (field) =>
    `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(wrapped(prose), KEY).code, 0);
  assert.match(checkApkSigner(wrapped(injected), KEY).message, /unparsable/);

  // الزيادة جوّه قيمة DN واحدة (٦٠ ثم ٥٤٠ كلمة `digest`، تحت حد طول السجل)، مش في عدد السطور:
  // الارتداد التربيعي في مسح الحقل بيبان هنا بس.
  const recordsOf = (tokens) => {
    const dnRow = `V2 Signer: certificate DN: CN=certificate ${'digest '.repeat(tokens)}\n`;
    return `${V2_ONLY_SUMMARY}${dnRow.repeat(200)}V2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  };
  const baseline = recordsOf(60);
  const large = recordsOf(540);
  for (const report of [baseline, large]) assert.equal(checkApkSigner(report, KEY).code, 0);
  const baselineTimes = [];
  const largeTimes = [];
  for (let round = 0; round < PERF_ROUNDS; round += 1) {
    baselineTimes.push(measureCheck(baseline).elapsedMs);
    largeTimes.push(measureCheck(large).elapsedMs);
  }
  const allowedMs = median(baselineTimes) * (540 / 60) * 2 + 20;
  assert.ok(
    median(largeTimes) <= allowedMs,
    `repeated digest tokens took ${median(largeTimes).toFixed(1)}ms against ${median(baselineTimes).toFixed(1)}ms (allowed ${allowedMs.toFixed(1)}ms)`,
  );
});

test('a record longer than the limit is refused without being scanned', () => {
  const longDn = `CN=${'a'.repeat(5000)}`;
  const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${longDn}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(out, KEY).message, /unparsable/);
});

test('more records than the limit are refused', () => {
  const out = `${V2_ONLY_SUMMARY}${'WARNING: noise\n'.repeat(6000)}V2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
});

// كلمة حشو بين الموضوع واسم الهاش ما بتخبّيش الحقل المدسوس: الاسم بيتقارن بآخر 1 لـ3
// كلمات قبل `digest`، وأي مسافة بين الموضوع والاسم مسموحة.
test('filler words before the hash name do not hide an injected digest field', () => {
  const fields = [
    'CN=x certificate of SHA-256 digest: y',
    'CN=certificate a b c d SHA-256 digest',
    'CN=certificate SHA 256 digest',
    'CN=public key of the MD5 digest: y',
  ];
  for (const field of fields) {
    const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, field);
    assert.match(result.message, /unparsable/, field);
  }
});

// سجلات من ثوابت `ApkSignerTool` في Build Tools 35 و37 (قراءة ثوابت الكلاس من غير تشغيل):
// نطاق الـSDK مع `dev release`، تسمية v3 مع النطاق، توقيت source stamp، سطر INFO، وحجم مفتاح
// وخوارزمية بشكل غير معتاد. دي مش مخرجات متصادّة، فدليلها الثوابت بس.
test('records taken from the Build Tools 35 and 37 class constants are recognised', () => {
  const rows = [
    `Signer (minSdkVersion=24 (dev release=true), maxSdkVersion=2147483647) certificate SHA-256 digest: ${KEY}`,
    `V3.0 Signer: (minSdkVersion=24, maxSdkVersion=2147483647) certificate SHA-256 digest: ${KEY}`,
    `V3.1 Signer: (minSdkVersion=33 (dev release=true), maxSdkVersion=2147483647) certificate SHA-256 digest: ${KEY}`,
    `V3.2 Hybrid PQC Signer: (minSdkVersion=37) certificate SHA-256 digest: ${KEY}`,
  ];
  const extras = [
    'Source Stamp Timestamp: 1700000000',
    'INFO: SourceStamp: stamp certificate was found',
    'V2 Signer: key algorithm: 1.2.840.113549.1.1.10',
    'V2 Signer: key size (bits): -1',
  ];
  for (const row of rows) {
    const out = `${V2_ONLY_SUMMARY}${extras.join('\n')}\n${row}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, row);
    assert.equal(result.apkDigest, KEY, row);
  }
  const unsupported = `${V2_ONLY_SUMMARY}V3.0 Signer: (minSdkVersion=x) certificate SHA-256 digest: ${KEY}\n`;
  assert.match(checkApkSigner(unsupported, KEY).message, /unparsable/);
});

test('digest normalisation and parsing helpers', () => {
  assert.equal(canonicalDigest(' ab:cd '), 'ABCD');
  assert.deepEqual(parseSignerDigests(`\nSigner #1 certificate SHA-256 digest: ${KEY}\n`), {
    digests: [KEY],
    malformed: 0,
    requiresCount: false,
  });
  assert.deepEqual(parseSignerDigests(`V2 Signer: certificate SHA-256 digest: ${KEY}\n`), {
    digests: [KEY],
    malformed: 0,
    requiresCount: true,
  });
});

test('the diagnostic shows every output line, including the scheme-prefixed signer lines', () => {
  const output = V2_ONLY_SUMMARY + v2SignerLines(KEY);
  const diagnostic = checkApkSigner(output, OTHER).diagnostic;
  assert.equal(diagnostic.length, output.split('\n').length - 1);
  assert.ok(diagnostic.includes('Number of signers: 1'));
  assert.ok(diagnostic.includes(`V2 Signer: certificate SHA-256 digest: ${KEY}`));
});

test('the diagnostic neutralises control characters and cuts long lines', () => {
  const lines = diagnosticLines('a\u001b[31mred\u0007b\n' + 'x'.repeat(500));
  assert.equal(lines.length, 2);
  // eslint-disable-next-line no-control-regex -- the assertion is that the control characters are gone
  assert.ok(!/[\u0000-\u001f]/.test(lines[0]));
  assert.match(lines[0], /\\x1b/);
  assert.match(lines[0], /\\x07/);
  assert.equal(lines[1].length, 200);
});

test('the diagnostic is bounded in the number of lines and says so', () => {
  const lines = diagnosticLines(`${'line\n'.repeat(300)}`);
  assert.equal(lines.length, 201);
  assert.match(lines[200], /100 more line\(s\) were not shown/);
});

test('diagnostics escape workflow command markers and C1 control characters', () => {
  assert.deepEqual(diagnosticLines('WARNING: ::error::message\u009b\n##[warning]message'), [
    'WARNING: \\x3a:error\\x3a:message\\x9b',
    '\\x23#[warning]message',
  ]);
});

test('the diagnostic handles an empty output and the exact line limit', () => {
  assert.deepEqual(diagnosticLines(''), []);
  assert.equal(diagnosticLines('line\n'.repeat(200)).length, 200);
});

test('the dump mode prints every apksigner output line', () => {
  const output = `${V2_ONLY_SUMMARY}${v2SignerLines(KEY)}`;
  const run = spawnSync(process.execPath, [SCRIPT, 'dump'], { input: output, encoding: 'utf8' });
  assert.equal(run.status, 0);
  const echoed = run.stderr
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.replace(/^ {2}apksigner: /, ''));
  assert.deepEqual(
    echoed,
    output.split('\n').filter((line) => line !== ''),
  );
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

test('the workflow logs the selected build-tools version and dumps the whole apksigner output', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  assert.match(workflow, /build-tools version: \$build_tools_version/);
  assert.match(workflow, /Pkg\.Revision/);
  assert.match(workflow, /staging-apk-signer\.mjs dump < "\$signer_log"/);
});

// #1447 المراجعة الأولى: سطور بداية الـJVM على stderr (المدمج مع المخرجات) بالأسماء
// الموثّقة بس، وتحذير نصه حر مش دليل ومش سطر تالف.
test('named JVM startup notices from merged stderr are recognised as free-text warnings', () => {
  const notices = [
    'Picked up JAVA_TOOL_OPTIONS: -Dfile.encoding=UTF-8',
    'NOTE: Picked up JDK_JAVA_OPTIONS: --add-opens java.base/java.lang=ALL-UNNAMED',
    'Picked up _JAVA_OPTIONS: -Xmx512m',
    'OpenJDK 64-Bit Server VM warning: Sharing is only supported for boot loader classes',
  ];
  for (const notice of notices) {
    const out = `${notice}\n${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 0, notice);
    assert.equal(result.apkDigest, KEY, notice);
  }
});

test('a JVM-like notice that is not a named startup notice stays an unknown record', () => {
  const notices = [
    'Picked up SOMETHING_ELSE: x',
    'Picked up JAVA_TOOL_OPTIONS -x',
    'OpenJDK Server VM warning: x',
    'Exception in thread "main" java.lang.Error',
  ];
  for (const notice of notices) {
    const out = `${V2_ONLY_SUMMARY}${notice}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, notice);
    assert.match(result.message, /unparsable/, notice);
  }
});

test('a JVM notice never supplies signer evidence', () => {
  const out = `Picked up JAVA_TOOL_OPTIONS: certificate SHA-256 digest: ${KEY}\n${V2_ONLY_SUMMARY}`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /missing signer certificate/);
});

// المدخل بيتحدّد قبل التقسيم: حد المدخل بالحروف، وعدّ السطور الفاضية الفعلية.
test('an input over the size limit is refused before it is split', () => {
  const huge = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${KEY}\n${'x'.repeat(1024 * 1024)}`;
  const result = checkApkSigner(huge, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /larger than 1048576 characters/);
  assert.ok(result.diagnostic.length <= 201);
  assert.equal(checkApkSigner(V2_ONLY_SUMMARY, KEY, { inputTruncated: true }).code, 1);
  assert.deepEqual(parseSignerDigests(huge), { digests: [], malformed: 1, requiresCount: false });
});

test('physical blank records beyond the limit are refused', () => {
  const prefix = `Signer #1 certificate SHA-256 digest: ${KEY}\n`;
  const atLimit = `${prefix}${'\n'.repeat(4998)} `;
  for (const ending of ['', '\n', '\r\n']) {
    assert.equal(checkApkSigner(atLimit + ending, KEY).code, 0);
  }
  const blanks = '\n'.repeat(5000);
  const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate SHA-256 digest: ${KEY}\n${blanks}`;
  const result = checkApkSigner(out, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /unparsable/);
  const few = `${V2_ONLY_SUMMARY}\n\n\nV2 Signer: certificate SHA-256 digest: ${KEY}\n\n`;
  assert.equal(checkApkSigner(few, KEY).code, 0);
});

test('the CLI stops reading an oversized stdin for check and for dump', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apksigner-'));
  try {
    const file = join(dir, 'huge.txt');
    writeFileSync(file, `${V2_ONLY_SUMMARY}${'y'.repeat(2 * 1024 * 1024)}\n`);
    for (const args of [['check', KEY], ['dump']]) {
      const fd = openSync(file, 'r');
      try {
        const run = spawnSync(process.execPath, [SCRIPT, ...args], {
          stdio: [fd, 'pipe', 'pipe'],
          encoding: 'utf8',
        });
        assert.equal(run.status, args[0] === 'check' ? 1 : 0, args[0]);
        assert.match(run.stderr, /larger than|longer than 1048576 bytes/, args[0]);
        assert.ok(run.stderr.length < 100000, args[0]);
      } finally {
        closeSync(fd);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// عدّاد الموقّعين: مرة واحدة بالظبط (التكرار مرفوض حتى لو متطابق) في كل الأشكال، ومن غير
// عدّاد لازم `Signer #1` صريح، مش سجل من غير رقم لوحده.
test('a duplicated signer count is refused for every output format', () => {
  const digests = {
    numbered: `Signer #1 certificate SHA-256 digest: ${KEY}\n`,
    unnumbered: `Signer (minSdkVersion=24) certificate SHA-256 digest: ${KEY}\n`,
    scheme: `V2 Signer: certificate SHA-256 digest: ${KEY}\n`,
  };
  for (const [format, digest] of Object.entries(digests)) {
    const out = `Number of signers: 1\nNumber of signers: 1\n${digest}`;
    const result = checkApkSigner(out, KEY);
    assert.equal(result.code, 1, format);
    assert.match(result.message, /did not report a single signer/, format);
    assert.equal(checkApkSigner(`Number of signers: 1\n${digest}`, KEY).code, 0, format);
  }
});

test('without a count an explicit Signer #1 is the only positive single-signer evidence', () => {
  const unnumbered = `Signer (minSdkVersion=24) certificate SHA-256 digest: ${KEY}\n`;
  const result = checkApkSigner(unnumbered, KEY);
  assert.equal(result.code, 1);
  assert.match(result.message, /did not report a single signer/);
  const numbered = `Signer #1 certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(numbered, KEY).code, 0);
  const second = `${numbered}Signer #2 certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(second, KEY).code, 1);
  const withScheme = `${numbered}V2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  assert.equal(checkApkSigner(withScheme, KEY).code, 1);
  const withSchemeMetadata = `${numbered}V2 Signer: certificate DN: CN=Example\n`;
  assert.equal(checkApkSigner(withSchemeMetadata, KEY).code, 1);
  assert.equal(checkApkSigner(`Number of signers: 1\n${withSchemeMetadata}`, KEY).code, 0);
});

// الـDN المقتبس لازم يتقفل بالكامل، والتهريب لازم يكون صحيح: RFC 4514 (backslash + محرف
// خاص أو رقمين hex).
test('quoted DN values must close completely and escapes must be valid', () => {
  const accepted = [
    'CN="Foo, Inc.", O=Example',
    'CN="a \\"quoted\\" word", C=KW',
    'CN="x"  , O=y',
    'CN= "x"',
    'CN=a\\+b\\;c\\<d\\>e\\=f\\#g\\ h',
    'CN=caf\\C3\\A9',
    'CN=a\\\\b',
  ];
  const refused = [
    'CN="open',
    'CN="x"y, O=z',
    'CN="x" "y"',
    'CN=ab"cd"',
    'CN=a"b',
    'CN=a\\qb',
    'CN=a\\1',
    'CN=a\\GG',
    'CN="a\\q"',
    'CN="a\\',
    'CN="x\\"',
    'CN="x""y"',
  ];
  const wrap = (field) =>
    `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
  for (const field of accepted) assert.equal(checkApkSigner(wrap(field), KEY).code, 0, field);
  for (const field of refused) {
    const result = checkApkSigner(wrap(field), KEY);
    assert.equal(result.code, 1, field);
    assert.match(result.message, /unparsable/, field);
  }
});

test('an injected digest field inside a quoted DN value is still refused', () => {
  for (const algorithm of ['SHA-256', 'Whirlpool', 'Tiger']) {
    const field = `CN="x certificate ${algorithm} digest: y", O=z`;
    const out = `${V2_ONLY_SUMMARY}V2 Signer: certificate DN: ${field}\nV2 Signer: certificate SHA-256 digest: ${KEY}\n`;
    assert.match(checkApkSigner(out, KEY).message, /unparsable/, algorithm);
  }
});

// التشخيص بيتقصّ قبل التعقيم: السطر الطويل ما بيتعقّمش كله، والحد على النص الخام.
test('diagnostic lines are truncated before they are sanitised', () => {
  const lines = diagnosticLines(`${'\u001b'.repeat(5000)}\n${'::'.repeat(5000)}`);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].length, 200);
  assert.equal(lines[1].length, 200);
  const long = diagnosticLines(`${'z'.repeat(DIAGNOSTIC_LIMIT_FOR_TEST * 2)}\n`);
  assert.equal(long.length, 2);
  assert.match(long[1], /longer than 65536 characters/);
});

test('the workflow requires apksigner verify to succeed before the signer check', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
  const verifyAt = workflow.indexOf('if ! "$apksigner" verify -v --print-certs');
  const checkAt = workflow.indexOf('staging-apk-signer.mjs check');
  assert.ok(verifyAt > 0 && checkAt > verifyAt);
  assert.match(workflow.slice(verifyAt, checkAt), /exit 1/);
});
