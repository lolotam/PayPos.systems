#!/usr/bin/env node
// فحص شهادة توقيع الـAPK لنسخة `staging` من مخرجات `apksigner verify --print-certs` (#1398، O-6).
// الفحص بيفرّق بين أربع حالات بدل رسالة واحدة: البصمة مش موجودة/مش مقروءة، أكتر من توقيع،
// أو بصمة مختلفة عن بصمة المفتاح المعتمد. المساواة المطلوبة ما بتتخفّفش: أي حالة غير
// المساواة التامة بتفشل. كل اللي بيتطبع هو مخرجات `apksigner` نفسها بعد إزالة محارف
// التحكّم، ومفيش سر: apksigner بيطبع شهادات عامة وخلاصة تحقق بس.
//
//   check <KEYSTORE_SHA-256>  ← بيقرا مخرجات apksigner من stdin، ويطبع بصمة الـAPK (hex كبير
//                               من غير نقطتين) على stdout لو طابقت، وإلا يفشل بتشخيص على stderr.
//   dump                     ← بيطبع كل سطور المخرجات اللي على stdin (محدود في العدد والطول
//                               وبعد إزالة محارف التحكّم) عشان التشخيص يبقى كامل.

import { pathToFileURL } from 'node:url';

// أسماء شهادات التوقيع اللي `apksigner` بيكتبها قبل كل سطر بصمة. الشكلين القديمين
// (`Signer #1` و`Signer (minSdkVersion=...)`) لسه مدعومين، لكن الشكل الحقيقي من
// `build-tools 37` بيسبق كل سطر بصمة باسم المخطط وبنقطتين: `V2 Signer:`، `V3.0 Signer:`،
// `V3.1 Signer:`، `V3.2 Hybrid Classical Signer:`… وده السبب اللي كان بيخلي التحقق يفشل
// من غير سبب واضح: الفحص القديم كان بيدوّر على `Signer` في أول السطر بس.
const LEGACY_LABEL = /^Signer (?:#\d+|\(minSdkVersion=\d+(?:, maxSdkVersion=\d+)?\))$/i;
// شهادة الـsource stamp هي شهادة Google مش توقيع التطبيق، فسطرها ما بيتحسبش في المقارنة.
const SOURCE_STAMP_LABEL = /^Source Stamp Signer:?$/i;
const SCHEME_LABEL = /^(?:V[12]|V3(?:\.[01])?|V3\.2 Hybrid (?:Classical|PQC)) Signer:$/i;
const HEX_64 = /^[0-9A-F]{64}$/;
// سطر الشهادة: `certificate` وبعدها اسم الخوارزمية وبعدها `digest:`. الفاصل بين الحقول
// مسافة أو تاب، لأن `apksigner` بيطبع نفس السطر بالشكلين: `V2 Signer: certificate
// SHA-256 digest: …` و`V2 Signer:\tcertificate SHA-256 digest:\t…`. الفحص القديم كان
// بيسيب الشكل التاب مش مقروء خالص، فبصمة مغلقة كانت بتعدي من غير ما تتحسب أصلاً.
const CERT_DIGEST_FIELD = /(^|[ \t])(certificate[ \t]+([^\s:]+)[ \t]+digest:)/i;
// خوارزميات تانية بتطلع مع نفس الشهادة (SHA-1 وMD5): السطر سليم، بس مش بصمة توقيع
// التطبيق، فبيتقفل من غير ما يتحسب تالف. أي خوارزمية غير معروفة بتتقفل الفحص كله.
const OTHER_CERTIFICATE_DIGESTS = new Set(['sha1', 'md5']);
// حدود السطر واحدة في الفحص كله (CRLF أو LF أو CR)، فمفيش regex بيمتد على أكتر من سطر
// — كان تربيعي على نص فاضي — ولا سطر بيتحسب مرتين بحدود مختلفة.
const LINE_BOUNDARY = /\r\n|\n|\r/;
const DECLARED_SIGNER_COUNT = /^[ \t]*Number of signers:[ \t]*(.*)$/i;
const NUMBERED_SIGNER = /^[ \t]*Signer #([0-9]+)\b/i;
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
 * يقرا اسم الموقّع اللي في أول سطر الشهادة، ويرجّع `null` لما السطر بيقول عن حقل تاني
 * (DN أو WARNING) أو عن شهادة الـsource stamp.
 *
 * @param {string} line سطر مخرجات apksigner
 * @param {RegExpExecArray} field نتيجة مطابقة `CERT_DIGEST_FIELD` في السطر ده
 * @returns {string | null} اسم الموقّع، أو `null` لو السطر مش عن توقيع التطبيق
 */
function readSignerLabel(line, field) {
  const label = line.slice(0, field.index + field[1].length).trim();
  // النقطتين جوه الاسم بتدل على حقل تاني زي DN أو WARNING.
  if (label.includes(':') && !/^[^:]*:$/.test(label)) return null;
  if (SOURCE_STAMP_LABEL.test(label)) return null;
  return label;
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
    const field = CERT_DIGEST_FIELD.exec(line);
    if (!field) continue;
    const label = readSignerLabel(line, field);
    if (label === null) continue;
    const algorithm = field[3].toLowerCase().replace(/[^a-z0-9]/g, '');
    if (algorithm !== 'sha256') {
      // خوارزمية معروفة تانية (SHA-1/MD5): سطر سليم بس مش بصمة توقيع التطبيق، وأي
      // خوارزمية مش معروفة بتتقفل الفحص.
      if (!OTHER_CERTIFICATE_DIGESTS.has(algorithm)) malformed += 1;
      continue;
    }
    if (!LEGACY_LABEL.test(label)) {
      requiresCount = true;
      if (!SCHEME_LABEL.test(label)) {
        malformed += 1;
        continue;
      }
    }
    const value = line.slice(field.index + field[1].length + field[2].length).trim();
    const digest = canonicalDigest(value);
    if (!/\s/.test(value) && HEX_64.test(digest)) digests.push(digest);
    else malformed += 1;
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
 * أسماء المخططات الجديدة بتحتاج عدّاد واحد صريح `Number of signers: 1`.
 * الصيغة القديمة ممكن تغفل العدّاد، لكن أي عدّاد أو رقم موقّع غير واحد يترفض.
 * القراءة سطر سطر: الـregex الممدود على النص كله كان تربيعي على مخرجات فاضية.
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
    if (declared) declaredCounts.push(declared[1].trim());
    const numbered = NUMBERED_SIGNER.exec(line);
    if (numbered) signerNumbers.add(numbered[1]);
  }
  if (requiresCount && declaredCounts.length !== 1) return false;
  if (declaredCounts.some((count) => count !== '1')) return false;
  return [...signerNumbers].every((number) => number === '1');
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
  if (digests.length === 0) {
    const why = malformed > 0 ? 'unparsable' : 'missing';
    return {
      code: 1,
      message: `the apksigner output has a ${why} signer certificate SHA-256 digest (apksigner output format or verification problem, not a certificate mismatch)`,
      diagnostic,
    };
  }
  const distinct = [...new Set(digests)];
  if (distinct.length !== 1 || malformed > 0) {
    return {
      code: 1,
      message: `expected exactly one signer certificate, found ${distinct.length} distinct (${malformed} unparsable)`,
      diagnostic,
    };
  }
  if (distinct[0] !== want) {
    return {
      code: 1,
      message: `signer certificate mismatch: apk=${distinct[0]} keystore=${want}`,
      diagnostic,
    };
  }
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
