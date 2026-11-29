#!/usr/bin/env node
// فحص شهادة توقيع الـAPK لنسخة `staging` من مخرجات `apksigner verify --print-certs` (#1398، O-6).
// الفحص بيفرّق بين أربع حالات بدل رسالة واحدة: البصمة مش موجودة/مش مقروءة، أكتر من توقيع،
// أو بصمة مختلفة عن بصمة المفتاح المعتمد. المساواة المطلوبة ما بتتخفّفش: أي حالة غير
// المساواة التامة بتفشل. كل اللي بيتطبع هو مخرجات `apksigner` نفسها بعد إزالة محارف
// التحكّم، ومفيش سر: apksigner بيطبع شهادات عامة وخلاصة تحقق بس.
//
// كل سطر بيحمل حقل بصمة لازم يبقى على شكل موثّق واحد بالظبط: اسم موقّع من قائمة السماح
// (الشكل القديم `Signer #1`، وشكل أدوات البناء 37 `V2 Signer:`) وحقل واحد موثّق
// (`certificate SHA-256 digest:`). أي سطر فيه حقل بصمة مش موثّق — أو فيه أكتر من حقل
// بصمة — بيترفض (fail-closed) بدل ما يتجاهل، عشان مفيش سطر بصمة يفوت الفحص جنب سطر
// صحيح. البصمة اللي بتتقارن هي SHA-256 لوحدها: SHA-1 وMD5 والـDN وبيانات المفتاح العام
// وشهادة source stamp بيانات مرافقة بتتقفل من غير ما تتحسب توقيع التطبيق.
//
//   check <KEYSTORE_SHA-256>  ← بيقرا مخرجات apksigner من stdin، ويطبع بصمة الـAPK (hex كبير
//                               من غير نقطتين) على stdout لو طابقت، وإلا يفشل بتشخيص على stderr.
//   dump                     ← بيطبع كل سطور المخرجات اللي على stdin (محدود في العدد والطول
//                               وبعد إزالة محارف التحكّم) عشان التشخيص يبقى كامل.

import { pathToFileURL } from 'node:url';

// حدود السطر: LF و CRLF بس. الـCR لوحده (من غير LF) مش موثّق في مخرجات apksigner،
// فبيضل جوّه السطر نفسه: لو اتقسم سطرين، الباقي ممكن يبان سطر توقيع مستقل. محرف التحكّم
// بيتخفى في التشخيص بدل ما يبقى حدّ سطر.
const LINE_BOUNDARY = /\r\n|\n/;

// كلمة `digest` مع `certificate` أو `public key` هي التي بتقول إن النص ده فيه حقل
// بصمة. أي سطر على الشكل ده لازم يبقى على الشكل الموثّق بالظبط؛ غير كده بيتحسب سطر
// تالف ويرفض الفحص كله (fail-closed). التضييق على `certificate`/`public key` بيخلي
// تحذيرات `apksigner` العامة (زي تحذيرات توقيع الـJAR) ماترفضش الفحص من غير سبب.
const DIGEST_TEXT = /digest/i;
const CERTIFICATE_TEXT = /certificate|public key/i;

// المسافة الأفقية الوحيدة المقبولة في الفحص كله: مسافة أو تاب. نفس القاعدة في اسم
// الموقّع، وبين الحقول، وفي سطر العدّاد — فسطر فيه مسافة تانية (زي الـvertical tab)
// بيرفض في كل الحالات بدل ما يعدّي في حالة ويتجاهل في التانية.
const HORIZONTAL = '[ \\t]';

// أسماء الموقّعين الموثّقين بالظبط:
//   - الشكل القديم: `Signer #1` و `Signer (minSdkVersion=…, maxSdkVersion=…)`.
//   - شكل أدوات البناء 37: `V2 Signer:`، `V3.0 Signer:`، `V3.1 Signer:`،
//     `V3.2 Hybrid Classical Signer:`، `V3.2 Hybrid PQC Signer:`.
//   - شهادة source stamp: `Source Stamp Signer:` (وبالنقطتين وبدونها) — دي شهادة
//     Google مش توقيع التطبيق، فحقلاتها بتتقفل من غير ما تتحسب بصمة توقيع.
const LEGACY_SIGNER_LABEL_SOURCES = [
  'Signer #[0-9]+',
  'Signer \\(minSdkVersion=[0-9]+(?:, maxSdkVersion=[0-9]+)?\\)',
];
const SCHEME_SIGNER_LABEL_SOURCES = [
  'V[12] Signer:',
  'V3(?:[.][01])? Signer:',
  'V3[.]2 Hybrid (?:Classical|PQC) Signer:',
];
const SOURCE_STAMP_LABEL_SOURCE = 'Source Stamp Signer:?';
const LABEL_SOURCE = `(?:${[
  ...LEGACY_SIGNER_LABEL_SOURCES,
  ...SCHEME_SIGNER_LABEL_SOURCES,
  SOURCE_STAMP_LABEL_SOURCE,
].join('|')})`;
const LEGACY_SIGNER_LABEL = new RegExp(`^(?:${LEGACY_SIGNER_LABEL_SOURCES.join('|')})$`, 'i');
const SOURCE_STAMP_LABEL = new RegExp(`^${SOURCE_STAMP_LABEL_SOURCE}$`, 'i');

/**
 * يبني نمط قيمة البصمة: hex بطول الخوارزمية، أو نفس الـhex مقسّم بنقطتين (الشكل القديم).
 *
 * @param {number} length طول البصمة بالـhex
 * @returns {string} مصدر نمط القيمة
 */
function hexValue(length) {
  return `(?:[0-9A-Fa-f]{${length}}|[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){${length / 2 - 1}})`;
}
const SHA_256_VALUE = hexValue(64);
const SHA_1_VALUE = hexValue(40);
const MD5_VALUE = hexValue(32);

// الحقول الموثّقة جوه سطر الشهادة. `certificate SHA-256 digest` هو الدليل الوحيد على
// توقيع التطبيق؛ الباقي بيانات مرافقة: بصمات SHA-1/MD5، الـDN، خوارزمية المفتاح وحجمه،
// وبصمات المفتاح العام (دي بصمة المفتاح مش بصمة الشهادة). أي اسم خوارزمية تاني
// (`SHA256` أو `SHA 256`) مش موثّق، فالسطر بيرفض بدل ما يتحسب `SHA-256` بالتصحيح.
const DOCUMENTED_ROWS = [
  { kind: 'evidence', source: `certificate SHA-256 digest:${HORIZONTAL}*(${SHA_256_VALUE})` },
  { kind: 'ancillary', source: `certificate SHA-1 digest:${HORIZONTAL}*(${SHA_1_VALUE})` },
  { kind: 'ancillary', source: `certificate MD5 digest:${HORIZONTAL}*(${MD5_VALUE})` },
  { kind: 'ancillary', source: `public key SHA-256 digest:${HORIZONTAL}*(${SHA_256_VALUE})` },
  { kind: 'ancillary', source: `public key SHA-1 digest:${HORIZONTAL}*(${SHA_1_VALUE})` },
  { kind: 'ancillary', source: `public key MD5 digest:${HORIZONTAL}*(${MD5_VALUE})` },
  { kind: 'ancillary', source: `certificate DN:${HORIZONTAL}*([^\\n]+)` },
  { kind: 'ancillary', source: `key algorithm:${HORIZONTAL}*([A-Za-z0-9-]+)` },
  { kind: 'ancillary', source: `key size \\(bits\\):${HORIZONTAL}*([0-9]+)` },
].map((row) => ({
  ...row,
  pattern: new RegExp(
    `^${HORIZONTAL}*(${LABEL_SOURCE})${HORIZONTAL}+${row.source}${HORIZONTAL}*$`,
    'i',
  ),
}));

// سطر العدّاد: `Number of signers: 1` بس. أي قيمة تانية مش مقروءة، فالفحص بيرفض بدل ما
// يعدّي على عدّاد ناقص أو غلط.
const DECLARED_SIGNER_COUNT = new RegExp(
  `^${HORIZONTAL}*Number of signers:${HORIZONTAL}*([0-9]+)${HORIZONTAL}*$`,
  'i',
);
const DECLARED_SIGNER_COUNT_PREFIX = new RegExp(`^${HORIZONTAL}*Number of signers:`, 'i');
const NUMBERED_SIGNER = new RegExp(`^${HORIZONTAL}*Signer #([0-9]+)\\b`, 'i');
const HEX_64 = /^[0-9A-F]{64}$/;
const MAX_DIAGNOSTIC_LINES = 200;
const MAX_LINE_LENGTH = 200;

/**
 * يوحّد بصمة لحروف hex كبيرة من غير نقطتين أو مسافات.
 *
 * @param {string} value البصمة كما ظهرت
 * @returns {string} الشكل الموحّد
 */
export function canonicalDigest(value) {
  return value.replace(/[\s:]/g, '').toUpperCase();
}

/**
 * يقسّم مخرجات apksigner لسطر بحدود واحدة، عشان كل جزء من الفحص يقرأ نفس السطور
 * بنفس الحدود (وخلاص الـregex يبقى سطر سطر بدل ما يمتد على النص كله).
 *
 * @param {string} output مخرجات apksigner
 * @returns {string[]} سطور المخرجات
 */
function splitLines(output) {
  return output.split(LINE_BOUNDARY);
}

/**
 * هل النص ده فيه حقل بصمة شكله موثّق؟ السطر (أو قيمة الحقل) اللي فيه كلمة `digest`
 * مع `certificate` أو `public key` شكله حقل بصمة، فلازم يبقى على الشكل الموثّق بالظبط.
 *
 * @param {string} text النص
 * @returns {boolean} هل فيه حقل بصمة
 */
function looksLikeDigestField(text) {
  return DIGEST_TEXT.test(text) && CERTIFICATE_TEXT.test(text);
}

/**
 * يحدّد سطر الشهادة: بصمة توقيع موثّقة، بيانات مرافقة موثّقة، أو سطر مش معروف.
 *
 * @param {string} line سطر مخرجات apksigner
 * @returns {{ kind: 'evidence' | 'ancillary' | 'unknown', label: string, value: string }} تصنيف السطر
 */
function classifyRow(line) {
  for (const row of DOCUMENTED_ROWS) {
    const match = row.pattern.exec(line);
    if (match === null) continue;
    const label = match[1];
    const value = match[2] ?? '';
    // شهادة source stamp شهادة Google مش توقيع التطبيق، فحقلاتها مرافقة.
    if (SOURCE_STAMP_LABEL.test(label)) return { kind: 'ancillary', label, value };
    // القيمة لازم ما تحتويش نص بصمة: سطر زي `certificate DN: CN=certificate SHA-256
    // digest: …` فيه بصمة مش موثّقة، فبترفض بدل ما يتجاهل.
    if (looksLikeDigestField(value)) return { kind: 'unknown', label, value };
    return { kind: row.kind, label, value };
  }
  return { kind: 'unknown', label: '', value: '' };
}

/**
 * يستخرج بصمات SHA-256 لشهادات التوقيع من مخرجات apksigner.
 *
 * @param {string} output مخرجات `apksigner verify --print-certs` (stdout و stderr)
 * @returns {{ digests: string[], malformed: number, requiresCount: boolean }} البصمات وعدد السطور التالفة وحاجة العدّاد
 */
export function parseSignerDigests(output) {
  return parseSignerDigestLines(splitLines(output));
}

/**
 * نفس `parseSignerDigests` بس على سطور جاهزة، عشان حدود السطر تفضل واحدة في الفحص كله.
 *
 * @param {string[]} lines سطور مخرجات apksigner
 * @returns {{ digests: string[], malformed: number, requiresCount: boolean }} البصمات وعدد السطور التالفة وحاجة العدّاد
 */
function parseSignerDigestLines(lines) {
  const digests = [];
  let malformed = 0;
  let requiresCount = false;
  for (const line of lines) {
    // السطر اللي مفيهوش حقل بصمة (خلاصة التحقق، سطر العدّاد، سطر DN نضيف) مش بيقدّم دليل.
    if (!looksLikeDigestField(line)) continue;
    const row = classifyRow(line);
    if (row.kind === 'unknown') {
      malformed += 1;
      continue;
    }
    if (row.kind === 'ancillary') continue;
    digests.push(canonicalDigest(row.value));
    // أسماء المخططات الجديدة مش بترقّم التوقيعات، فتحتاج عدّاد معلن واحد صريح.
    if (!LEGACY_SIGNER_LABEL.test(row.label)) requiresCount = true;
  }
  return { digests, malformed, requiresCount };
}

/**
 * يشيل محارف التحكّم من سطر عشان ما يقدرش يزوّر شكل السطر في لوج الشغلانة.
 *
 * @param {string} text السطر الأصلي
 * @returns {string} السطر بعد إزالة محارف التحكّم
 */
export function neutralizeControlChars(text) {
  return text.replace(
    // eslint-disable-next-line no-control-regex -- matching the control characters is the whole point here
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
    (char) => `\\x${char.codePointAt(0).toString(16).padStart(2, '0')}`,
  );
}

/**
 * كل سطور مخرجات apksigner للتشخيص، بعد إزالة محارف التحكّم وقصّ السطر الطويل، وبحد أقصى
 * في عدد السطور. الفلاتر اللي كانت بتجيب سطور معيّنة بس كانت بتخفي سطور الشهادة
 * (`V2 Signer: …`) خفيان كامل، فالتشخيص لازم يعرض الملف زي ما هو.
 *
 * @param {string} output مخرجات apksigner
 * @returns {string[]} سطور التشخيص
 */
export function diagnosticLines(output) {
  return diagnosticLinesFrom(splitLines(output));
}

/**
 * نفس `diagnosticLines` بس على سطور جاهزة.
 *
 * @param {string[]} lines سطور مخرجات apksigner
 * @returns {string[]} سطور التشخيص
 */
function diagnosticLinesFrom(lines) {
  const kept = lines.length > 0 && lines[lines.length - 1] === '' ? lines.slice(0, -1) : lines;
  const shown = kept.slice(0, MAX_DIAGNOSTIC_LINES).map((line) =>
    neutralizeControlChars(line)
      .replace(/::|##\[/g, (marker) => `\\x${marker.charCodeAt(0).toString(16)}${marker.slice(1)}`)
      .slice(0, MAX_LINE_LENGTH),
  );
  if (kept.length > MAX_DIAGNOSTIC_LINES) {
    shown.push(
      `... ${kept.length - MAX_DIAGNOSTIC_LINES} more line(s) were not shown (the output is limited to ${MAX_DIAGNOSTIC_LINES} lines)`,
    );
  }
  return shown;
}

/**
 * بيتأكد إن `apksigner`.report توقيع واحد بس: عدّاد معلن `Number of signers: 1` أو
 * ترقيم التوقيعات القديم `Signer #1`. أي عدّاد تاني أو ترقيم أكبر من واحد = رفض.
 * أسماء المخططات الجديدة محتاجة عدّاد صريح واحد بالظبط، وسطر عدّاد مش مقروء رفض.
 *
 * @param {string[]} lines سطور مخرجات apksigner
 * @param {boolean} requiresCount هل صيغة البصمة بتحتاج عدّاد صريح
 * @returns {boolean} هل التوقيع واحد
 */
function reportsSingleSigner(lines, requiresCount) {
  const declaredCounts = [];
  const signerNumbers = new Set();
  for (const line of lines) {
    const declared = DECLARED_SIGNER_COUNT.exec(line);
    if (declared) declaredCounts.push(declared[1]);
    else if (DECLARED_SIGNER_COUNT_PREFIX.test(line)) return false;
    const numbered = NUMBERED_SIGNER.exec(line);
    if (numbered) signerNumbers.add(numbered[1]);
  }
  if (requiresCount && declaredCounts.length !== 1) return false;
  if (declaredCounts.some((count) => count !== '1')) return false;
  return [...signerNumbers].every((number) => number === '1');
}

/**
 * نتيجة الفشل لما مفيش بصمة توقيع في المخرجات: ناقصة أو سطر تالف.
 *
 * @param {number} malformed عدد السطور التالفة
 * @param {string[]} diagnostic سطور التشخيص
 * @returns {{ code: number, message: string, diagnostic: string[] }} النتيجة
 */
function missingDigestFailure(malformed, diagnostic) {
  const why = malformed > 0 ? 'an unparsable' : 'a missing';
  return {
    code: 1,
    message: `the apksigner output has ${why} signer certificate SHA-256 digest (apksigner output format or verification problem, not a certificate mismatch)`,
    diagnostic,
  };
}

/**
 * نتيجة الفشل لما المخرجات فيها أكتر من شهادة، أو فيها سطر تالف جنب شهادة سليمة.
 *
 * @param {number} distinctCount عدد الشهادات المختلفة
 * @param {number} malformed عدد السطور التالفة
 * @param {string[]} diagnostic سطور التشخيص
 * @returns {{ code: number, message: string, diagnostic: string[] }} النتيجة
 */
function distinctCertificatesFailure(distinctCount, malformed, diagnostic) {
  return {
    code: 1,
    message: `expected exactly one signer certificate, found ${distinctCount} distinct (${malformed} unparsable)`,
    diagnostic,
  };
}

/**
 * نتيجة الفشل لما الشهادة المعروضة مش هي المعتمدة.
 *
 * @param {string} apkDigest بصمة الـAPK
 * @param {string} expectedDigest بصمة المفتاح المعتمد
 * @param {string[]} diagnostic سطور التشخيص
 * @returns {{ code: number, message: string, diagnostic: string[] }} النتيجة
 */
function fingerprintMismatchFailure(apkDigest, expectedDigest, diagnostic) {
  return {
    code: 1,
    message: `signer certificate mismatch: apk=${apkDigest} keystore=${expectedDigest}`,
    diagnostic,
  };
}

/**
 * يقارن توقيع الـAPK ببصمة المفتاح المعتمد، ويفرّق بين أسباب الفشل.
 *
 * @param {string} output مخرجات apksigner
 * @param {string} expected بصمة شهادة المفتاح (SHA-256)
 * @returns {{ code: number, apkDigest?: string, message: string, diagnostic: string[] }} النتيجة
 */
export function checkApkSigner(output, expected) {
  const want = canonicalDigest(expected);
  if (!HEX_64.test(want)) {
    return {
      code: 1,
      message: 'the expected keystore fingerprint is empty or not a SHA-256 value',
      diagnostic: [],
    };
  }
  const lines = splitLines(output);
  const { digests, malformed, requiresCount } = parseSignerDigestLines(lines);
  const diagnostic = diagnosticLinesFrom(lines);
  if (!reportsSingleSigner(lines, requiresCount)) {
    return { code: 1, message: 'apksigner did not report a single signer', diagnostic };
  }
  if (digests.length === 0) return missingDigestFailure(malformed, diagnostic);
  const distinct = [...new Set(digests)];
  if (distinct.length !== 1 || malformed > 0) {
    return distinctCertificatesFailure(distinct.length, malformed, diagnostic);
  }
  if (distinct[0] !== want) return fingerprintMismatchFailure(distinct[0], want, diagnostic);
  return {
    code: 0,
    apkDigest: distinct[0],
    message: 'the APK signer matches the keystore certificate',
    diagnostic,
  };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  if (command === 'dump') {
    for (const line of diagnosticLines(await readStdin()))
      process.stderr.write(`  apksigner: ${line}\n`);
  } else if (command === 'check') {
    const verification = checkApkSigner(await readStdin(), process.argv[3] ?? '');
    if (verification.code === 0) {
      process.stdout.write(`${verification.apkDigest}\n`);
    } else {
      process.stderr.write(`staging apk signer: ${verification.message}\n`);
      for (const line of verification.diagnostic) process.stderr.write(`  apksigner: ${line}\n`);
    }
    process.exitCode = verification.code;
  } else {
    process.stderr.write(
      'usage: staging-apk-signer.mjs check <KEYSTORE_SHA-256> < apksigner-output\n' +
        '       staging-apk-signer.mjs dump < apksigner-output\n',
    );
    process.exit(2);
  }
}
