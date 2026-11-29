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
// اسم الحقل الموثّق بيقبل أي مسافة أفقية بين كلماته (مسافة أو تاب)، واسم الخوارزمية
// بيفضل بالشكل الموثّق بالظبط. قيمة الـDN نص حر: بتتقفل بس لو حملت حقل بصمة مدسوس —
// شكله موضوع (شهادة أو مفتاح عام) واسم خوارزمية وكلمة `digest`، والتسلسل لازم يبقى
// جوّه حقل واحد من حقول الـDN. الفاصل بعد `digest` مش شرط: النقطتان و`=` وغياب
// الفاصل كلهم حقل مدسوس. الموضوع في حقل والفاصل في حقل تاني مش حقل مدسوس، عشان اسم
// عادي زي `CN=Certificate Services, OU=Digest: Operations` ما يرفضش APK سليم. اسم سطر
// العدّاد بيقبل كمان أي مسافة أفقية بين كلماته، وأي فاصل تاني (زي العمود الرأسي أو
// مسافة قبل النقطتين) سطر تالف: بيتشخّص وبيرفض، ما بيختفيش من الفحص.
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

// كلمة `digest` هي اللي بتقول إن السطر ده فيه حقل بصمة. أي سطر على الشكل ده لازم
// يبقى على الشكل الموثّق بالظبط؛ غير كده بيتحسب سطر تالف ويرفض الفحص كله (fail-closed).
// التضييق على `certificate`/`public key` بيخلي تحذيرات `apksigner` العامة (زي تحذيرات
// توقيع الـJAR) ماترفضش الفحص من غير سبب.
//
// `DIGEST_TEXT` بيكشف الكلمة في أي نص، و`DIGEST_WORD` بيقارن كلمة كاملة جوه الـDN.
const DIGEST_WORD = 'digest';
const DIGEST_TEXT = new RegExp(DIGEST_WORD, 'i');
const CERTIFICATE_TEXT = /certificate/i;

// المسافة الأفقية الوحيدة المقبولة في الفحص كله: مسافة أو تاب. نفس القاعدة في اسم
// الموقّع، وبين كلمات اسم الحقل، وفي سطر العدّاد — فسطر فيه مسافة تانية (زي الـvertical tab)
// بيرفض في كل الحالات بدل ما يعدّي في حالة ويتجاهل في التانية.
const HORIZONTAL = '[ \\t]';

// الفاصل بين كلمات اسم الحقل: مسافة أفقية واحدة أو أكتر (مسافة أو تاب). الأداة بتطبع
// السطر بأفقيات مختلفة، فالسطر الموثّق بيقبل أي مسافة أفقية بين كلمات الحقل، واسم
// الخوارزمية نفسه بيتقارن بالشكل الموثّق بالظبط.
const TOKEN_SEPARATOR = `${HORIZONTAL}+`;

// أي مسافة (أفقية أو عمودية) من غير سطر جديد. دي بتُستخدم في كشف السطر بس: السطر اللي
// مسافته مش موثّقة لازم يتشخّص، ما يختفيش من الفحص.
const ANY_WHITESPACE = '[^\\S\\n]';

// كشف `public key` في السطر: أي مسافة بين الكلمتين مقبولة في الكشف، لأن السطر اللي
// فاصله مش موثّق (زي العمود الرأسي) لازم يتشخّص كسطر بصمة ويرفض، ما يتجاهَلش ويفوت
// الفحص جنب سطر صحيح. نفس القاعدة بتتستخدم في كشف الحقل المدسوس جوّه قيمة الـDN.
const PUBLIC_KEY_SOURCE = `public${ANY_WHITESPACE}+key`;
const PUBLIC_KEY_TEXT = new RegExp(PUBLIC_KEY_SOURCE, 'i');

// أسماء الموقّعين الموثّقين بالظبط:
//   - الشكل القديم: `Signer #1` و `Signer (minSdkVersion=…, maxSdkVersion=…)`.
//   - شكل أدوات البناء 37: `V2 Signer:` — ده الشكل الوحيد اللي اتشال من مخرجات
//     حقيقية (Build Tools 37 على APK عام، fixture تحت في الاختبار).
//   - أشكال `V3.0 Signer:` و`V3.1 Signer:` و`V3.2 Hybrid Classical Signer:` و
//     `V3.2 Hybrid PQC Signer:` منقولة من قائمة السماح الأولى: `apksigner` بيكتبها
//     بنفس الشكل، بس مفيش مخرجات متصادَّدة عليها في الفيكسير، فبتفضل مسموحة.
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

// موضوعا الحقل الموثّق: شهادة التطبيق أو المفتاح العام بتاعها.
const CERTIFICATE_SUBJECT = 'certificate';
const PUBLIC_KEY_SUBJECT = `public${TOKEN_SEPARATOR}key`;

/**
 * يبني مصدر نمط حقل بصمة موثّق: الموضوع واسم الخوارزمية مفصولين بمسافة أفقية، وبعدها
 * `digest:` والقيمة.
 *
 * @param {string} subject موضوع الحقل (`certificate` أو `public key`)
 * @param {string} algorithm اسم الخوارزمية بالشكل الموثّق بالظبط
 * @param {string} valuePattern نمط قيمة البصمة
 * @returns {string} مصدر نمط الحقل
 */
function digestFieldSource(subject, algorithm, valuePattern) {
  return `${subject}${TOKEN_SEPARATOR}${algorithm}${TOKEN_SEPARATOR}digest:${HORIZONTAL}*(${valuePattern})`;
}

// الحقول الموثّقة جوه سطر الشهادة. `certificate SHA-256 digest` هو الدليل الوحيد على
// توقيع التطبيق؛ الباقي بيانات مرافقة: بصمات SHA-1/MD5، الـDN، خوارزمية المفتاح وحجمه،
// وبصمات المفتاح العام (دي بصمة المفتاح مش بصمة الشهادة). أي اسم خوارزمية تاني
// (`SHA256` أو `SHA 256`) مش موثّق، فالسطر بيرفض بدل ما يتحسب `SHA-256` بالتصحيح.
const DOCUMENTED_ROWS = [
  { kind: 'evidence', source: digestFieldSource(CERTIFICATE_SUBJECT, 'SHA-256', SHA_256_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(CERTIFICATE_SUBJECT, 'SHA-1', SHA_1_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(CERTIFICATE_SUBJECT, 'MD5', MD5_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'SHA-256', SHA_256_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'SHA-1', SHA_1_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'MD5', MD5_VALUE) },
  { kind: 'ancillary', source: `certificate${TOKEN_SEPARATOR}DN:${HORIZONTAL}*([^\\n]+)` },
  { kind: 'ancillary', source: `key${TOKEN_SEPARATOR}algorithm:${HORIZONTAL}*([A-Za-z0-9-]+)` },
  {
    kind: 'ancillary',
    source: `key${TOKEN_SEPARATOR}size${TOKEN_SEPARATOR}\\(bits\\):${HORIZONTAL}*([0-9]+)`,
  },
].map((row) => ({
  ...row,
  pattern: new RegExp(
    `^${HORIZONTAL}*(${LABEL_SOURCE})${HORIZONTAL}+${row.source}${HORIZONTAL}*$`,
    'i',
  ),
}));

// حقل بصمة مدسوس جوّه قيمة الـDN. شكله: موضوع (شهادة أو مفتاح عام) + اسم خوارزمية +
// كلمة `digest`، والتسلسل لازم يبقى متصل وجوه حقل واحد من حقول الـDN: الموضوع في `CN`
// والفاصل في `OU` مش حقل واحد، فمش حقل مدسوس.
//
// الفاصل بعد `digest` مش شرط: النقطتان و`=` وغياب الفاصل كلهم حقل مدسوس، والحقل بيفضح
// نفسه باسم الخوارزمية اللي قبل `digest`.
//
// كلمات الـDN: أقصى سلسلة من الحروف والأرقام والشرطة والشرطة السفلية. أي محرف تاني
// (فاصلة، نقطتين، `=`، مسافة) بيفصل بين الكلمات، والفاصل المهرّب (بعده backslash) مش
// فاصل بين الحقول.
const DN_WORD = /[A-Za-z0-9_-]+/g;

// كلمات الموضوع: `certificate` أو `public key` (والمسافة بين الكلمتين التانية أي
// مسافة، زي الكشف عن سطر المفتاح العام).
const PUBLIC_WORD = 'public';
const KEY_WORD = 'key';

// كلمتين الموضوع `public key` لازم تفصلهم مسافة، وإلا هما كلمتين مش موضوع واحد.
const PUBLIC_KEY_GAP = new RegExp(`^${ANY_WHITESPACE}+$`);

// اسم الخوارزمية بعد تجريد الفواصل: حروف وأرقام، لازم يبدأ بحرف. والرقم شرط: هو اللي
// بيفرق بين اسم خوارزمية (`SHA-256`، `SHA 256`، `MD5`) ونص عادي (`Services`).
const ALGORITHM_NAME = /^[A-Za-z][A-Za-z0-9]*$/;
const ALGORITHM_DIGIT = /[0-9]/;

// سطر العدّاد: `Number of signers: 1` بس، واسمه بيقبل أي مسافة أفقية بين كلماته
// (مسافة أو تاب) زي اسم الحقل الموثّق. أي قيمة تانية مش مقروءة، فالفحص بيرفض بدل ما
// يعدّي على عدّاد ناقص أو غلط.
const DECLARED_SIGNER_COUNT = new RegExp(
  `^${HORIZONTAL}*Number${HORIZONTAL}+of${HORIZONTAL}+signers:${HORIZONTAL}*([0-9]+)${HORIZONTAL}*$`,
  'i',
);
// سطر عدّاد مش على الشكل الموثّق (فاصل مش أفقي بين الكلمات، مسافة قبل النقطتين، مسافة
// بادئة غلط، أو قيمة مش مقروءة) هو سطر تالف مش سطر غايب: لازم يتشخّص وبيرفض، ما
// يختفيش من الفحص ويسيب التوقيع يعدّي.
const SIGNER_COUNT_ROW = new RegExp(
  `^${ANY_WHITESPACE}*Number${ANY_WHITESPACE}*of${ANY_WHITESPACE}*signers${ANY_WHITESPACE}*:`,
  'i',
);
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
 * هل السطر ده ممكن يكون سطر بصمة؟ السطر اللي فيه كلمة `digest` مع `certificate` أو
 * `public key` (أي مسافة بين الكلمتين) شكله حقل بصمة، فلازم يبقى على الشكل الموثّق
 * بالظبط.
 *
 * @param {string} text النص
 * @returns {boolean} هل السطر ممكن يكون سطر بصمة
 */
function looksLikeDigestField(text) {
  return DIGEST_TEXT.test(text) && (CERTIFICATE_TEXT.test(text) || PUBLIC_KEY_TEXT.test(text));
}

/**
 * هل جوّه قيمة الـDN ده فيه حقل بصمة مدسوس؟
 *
 * حقول الـDN بتتقسم على الفواصل (فاصلة أو `+`)، والفاصل المهرّب (اللي بعده backslash)
 * مش فاصل: الحقل المدسوس لازم يبقى جوّه حقل واحد. المسح خطّي: مرور واحد على القيمة،
 * وممرور واحد على كل حقل جوّاها.
 *
 * @param {string} value قيمة الحقل (نص الـDN)
 * @returns {boolean} هل فيه حقل بصمة مدسوس
 */
function hasInjectedDigestField(value) {
  let fieldStart = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    // المحرف اللي بعد الـbackslash مهرّب: فاصل مهرّب مش فاصل بين الحقول.
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char !== ',' && char !== '+') continue;
    if (hasInjectedDigestInField(value.slice(fieldStart, index))) return true;
    fieldStart = index + 1;
  }
  return hasInjectedDigestInField(value.slice(fieldStart));
}

/**
 * هل جوّه حقل الـDN الواحد ده فيه حقل بصمة مدسوس؟
 *
 * التسلسل المدسوس: موضوع (شهادة أو مفتاح عام) + اسم خوارزمية + كلمة `digest`. اسم
 * الخوارزمية لازم يكون فيه رقم عشان يبقى اسم خوارزمية مش نص عادي، والفاصل بعد
 * `digest` مش شرط: النقطتان و`=` وغياب الفاصل كلهم نفس الحقل المدسوس.
 *
 * @param {string} field حقل واحد من حقول الـDN
 * @returns {boolean} هل فيه حقل بصمة مدسوس
 */
function hasInjectedDigestInField(field) {
  let subjectActive = false;
  let algorithm = '';
  let previousLower = '';
  let previousEnd = 0;
  for (const match of field.matchAll(DN_WORD)) {
    const word = match[0];
    const gap = field.slice(previousEnd, match.index);
    previousEnd = match.index + word.length;
    const lower = word.toLowerCase();
    const startsSubject =
      lower === CERTIFICATE_SUBJECT ||
      (lower === KEY_WORD && previousLower === PUBLIC_WORD && PUBLIC_KEY_GAP.test(gap));
    // الكلمه دي جزء من تسلسل الموضوع: العلامة والفواصل جوّه الحقل نفسه جزء من قيمته،
    // فالفاصل المهرّب ما بيقطعش الحقل وما بيقطعش التسلسل.
    if (subjectActive) {
      if (lower === DIGEST_WORD && isAlgorithmName(algorithm)) return true;
      algorithm += word.replace(/[^A-Za-z0-9]/g, '');
    } else {
      algorithm = '';
      subjectActive = startsSubject;
    }
    previousLower = lower;
  }
  return false;
}

/**
 * هل الاسم ده اسم خوارزمية؟ حروف وأرقام، لازم يبدأ بحرف وفيه رقم.
 *
 * @param {string} name الاسم بعد تجريد الفواصل
 * @returns {boolean} هل هو اسم خوارزمية
 */
function isAlgorithmName(name) {
  return ALGORITHM_NAME.test(name) && ALGORITHM_DIGIT.test(name);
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
    // القيمة لازم ما تحتويش حقل بصمة مدسوس: سطر زي `certificate DN: CN=certificate
    // SHA-256 digest: …` فيه بصمة مش موثّقة، فبترفض بدل ما يتجاهل. الفحص ده بيغطي
    // شهادة source stamp كمان: نفس الـDN المدسوس لازم يترفض تحت أي اسم موقّع.
    if (hasInjectedDigestField(value)) return { kind: 'unknown', label, value };
    // شهادة source stamp شهادة Google مش توقيع التطبيق، فحقلاتها مرافقة.
    if (SOURCE_STAMP_LABEL.test(label)) return { kind: 'ancillary', label, value };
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
    if (declared) {
      declaredCounts.push(declared[1]);
    } else if (SIGNER_COUNT_ROW.test(line)) {
      // سطر عدّاد مش على الشكل الموثّق: العدّاد ما بيختفيش من الفحص، الفحص بيرفض.
      return false;
    }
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
