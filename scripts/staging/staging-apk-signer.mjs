#!/usr/bin/env node
// فحص شهادة توقيع الـAPK لنسخة `staging` من مخرجات `apksigner verify -v --print-certs` (#1398، #1431، O-6).
// الفحص بيفرّق بين أربع حالات: البصمة مش موجودة/مش مقروءة، أكتر من توقيع، سجل مش معروف،
// أو بصمة مختلفة عن بصمة المفتاح المعتمد. المساواة المطلوبة ما بتتخفّفش: أي حالة غير
// المساواة التامة بتفشل. كل اللي بيتطبع هو مخرجات `apksigner` نفسها بعد إزالة محارف
// التحكّم، ومفيش سر: apksigner بيطبع شهادات عامة وخلاصة تحقق بس.
//
// الشكل المدعوم (لغة واحدة، fail-closed): كل سطر مش فاضي لازم يطابق سجل واحد من السجلات
// الموثّقة تحت بالظبط، وأي سجل تاني (حتى لو مفيهوش كلمة بصمة) بيتحسب تالف وبيرفض الفحص
// بدل ما يتجاهل:
//   - خلاصة التحقق: `Verifies` و`Verified using vN scheme (…): true|false` و
//     `Verified for SourceStamp: true|false`.
//   - عدّاد الموقّعين: `Number of signers: N`. أي سطر بيبدأ بـ`Number` ويذكر `signers` من
//     غير الشكل ده (نقطتين ناقصة أو مبدّلة، فاصل غلط) عدّاد تالف: بيرفض.
//   - تحذيرات: `WARNING: …`. نصها حر وبيتعامل معاه كنص خام: مبيقدّمش دليل أبداً.
//   - سجل موقّع: اسم موقّع من قائمة السماح (الشكل القديم `Signer #1`، وأشكال أدوات
//     البناء 37 `V2 Signer:` …) وبعده حقل واحد موثّق: بصمة (`certificate SHA-256 digest:`
//     هي الدليل الوحيد؛ SHA-1 وMD5 وبصمات المفتاح العام بيانات مرافقة)، أو `certificate
//     DN:`، أو خوارزمية المفتاح وحجمه. السطر لازم يطابق ده من أوله لآخره: أي حقل زيادة،
//     فاصل غير موثّق، أو اسم خوارزمية مكتوب بشكل تاني بيخلي السطر مرفوض.
//   - قيمة الـDN بتتفكّ لحقولها (`type=value` مفصولة بفاصلة أو `+` أو `;`، والمهرّب
//     بـbackslash، والقيمة المقتبسة بعلامات تنصيص). DN مش مفكوك أو فيه حقل بصمة مدسوس
//     (`certificate`/`public key` + اسم خوارزمية هاش معروف + `digest`) بيرفض. نص عادي زي
//     `Certificate Tier 2 Digest Services` مش اسم خوارزمية، فبيفضل بيانات مرافقة.
//
// الشغل خطّي ومحدود: المدخل الأكبر من `MAX_INPUT_LENGTH` بيترفض قبل أي تقسيم (وقراءة الـCLI
// من stdin بتتوقّف عند نفس الحد)، والسطر الأطول من `MAX_RECORD_LENGTH` أو الزيادة عن
// `MAX_RECORDS` سجل (السطور الفاضية الفعلية بتتحسب كسجلات) تالف من غير ما يتمسح، ومسح
// الـDN مرور واحد على القيمة.
//
// عدّاد الموقّعين: لازم `Number of signers: 1` مرة واحدة بالظبط (التكرار مرفوض حتى لو
// متطابق)، أو من غير عدّاد لازم `Signer #1` صريح (مفيش تخمين من سطر من غير رقم).
//
// حدود الأدلة: شكل `V2 Signer:` اتشال من مخرجات حقيقية (Build Tools 37 على APK عام، الفيكسير
// في الاختبار). أشكال V3.x المسموحة (`V3.0` و`V3.1` و`V3.2 Hybrid …`) منقولة من ثوابت
// `ApkSignerTool` وما اتصادّتش على مخرجات حقيقية: غير متحقق منها، وبتفضل مسموحة بس بعدّاد
// صريح. أسماء الحقول بتتطابق بحالة الحروف زي ما اتشافت (`certificate SHA-256 digest`).
//
// الـworkflow بيشترط نجاح `apksigner verify` (exit 0) قبل ما يستدعي `check` (خطوة
// `Check the signed APK`)، فالسكربت ده بيفحص الشهادة والعدّاد بس، مش حكم التحقق نفسه.
//
// سطور بداية الـJVM في stderr (المدمج مع stdout) اللي بتتعرف بالاسم: `Picked up
// JAVA_TOOL_OPTIONS:` و`_JAVA_OPTIONS` و`JDK_JAVA_OPTIONS` (بـ`NOTE: ` قدامها أو من
// غيرها) و`OpenJDK …-Bit Server VM warning:` — دي بس، وبتتعامل كتحذير نصه حر، مش دليل.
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

// المسافة الأفقية الوحيدة المقبولة في الفحص كله: مسافة أو تاب. نفس القاعدة في اسم
// الموقّع، وبين كلمات اسم الحقل، وفي سطر العدّاد — فسطر فيه مسافة تانية (زي الـvertical tab)
// بيرفض في كل الحالات بدل ما يعدّي في حالة ويتجاهل في التانية.
const HORIZONTAL = '[ \\t]';
const TOKEN_SEPARATOR = `${HORIZONTAL}+`;

// أي مسافة (أفقية أو عمودية) من غير سطر جديد: بتُستخدم بس في فاصل `public key` جوّه الـDN.
const ANY_WHITESPACE = '[^\\S\\n]';

// حدود الشغل: apksigner الحقيقي بيطبع عشرات السطور، فأي سجل أطول أو أكتر من كده تالف.
const MAX_RECORD_LENGTH = 4096;
const MAX_RECORDS = 5000;
// حد المدخل كله (حروف/بايت) قبل أي تقسيم: apksigner الحقيقي بيطبع كام كيلوبايت.
const MAX_INPUT_LENGTH = 1024 * 1024;
// الجزء اللي بيتعرض في التشخيص من مدخل أكبر من الحد.
const DIAGNOSTIC_SOURCE_LIMIT = 64 * 1024;

// أسماء الموقّعين الموثّقين بالظبط:
//   - الشكل القديم: `Signer #1` و `Signer (minSdkVersion=…, maxSdkVersion=…)`.
//   - شكل أدوات البناء 37: `V2 Signer:` — ده الشكل الوحيد اللي اتشال من مخرجات
//     حقيقية (Build Tools 37 على APK عام، fixture تحت في الاختبار).
//   - أشكال `V3.0 Signer:` و`V3.1 Signer:` و`V3.2 Hybrid Classical Signer:` و
//     `V3.2 Hybrid PQC Signer:` منقولة من قائمة السماح الأولى: `apksigner` بيكتبها
//     بنفس الشكل، بس مفيش مخرجات متصادَّدة عليها في الفيكسير، فبتفضل مسموحة.
//   - شهادة source stamp: `Source Stamp Signer:` (وبالنقطتين وبدونها) — دي شهادة
//     Google مش توقيع التطبيق، فحقلاتها بتتقفل من غير ما تتحسب بصمة توقيع.
// نطاق الـSDK اللي أدوات البناء بتطبعه جوّه اسم موقّع v3 (ثوابت `ApkSignerTool` في Build Tools
// 35 و37): `(minSdkVersion=N[ (dev release=true)][, maxSdkVersion=N])`.
const SDK_RANGE =
  '\\(minSdkVersion=[0-9]+(?: \\(dev release=true\\))?(?:, maxSdkVersion=[0-9]+)?\\)';
const LEGACY_SIGNER_LABEL_SOURCES = ['Signer #[0-9]+', `Signer ${SDK_RANGE}`];
const SCHEME_SIGNER_LABEL_SOURCES = [
  'V[12] Signer:',
  `V3(?:[.][01])? Signer:(?: ${SDK_RANGE})?`,
  `V3[.]2 Hybrid (?:Classical|PQC) Signer:(?: ${SDK_RANGE})?`,
];
const SOURCE_STAMP_LABEL_SOURCE = 'Source Stamp Signer:?';
const LABEL_SOURCE = `(?:${[
  ...LEGACY_SIGNER_LABEL_SOURCES,
  ...SCHEME_SIGNER_LABEL_SOURCES,
  SOURCE_STAMP_LABEL_SOURCE,
].join('|')})`;
const LEGACY_SIGNER_LABEL = new RegExp(`^(?:${LEGACY_SIGNER_LABEL_SOURCES.join('|')})$`);
const NUMBERED_SIGNER_LABEL = /^Signer #([0-9]+)$/;
const SOURCE_STAMP_LABEL = new RegExp(`^${SOURCE_STAMP_LABEL_SOURCE}$`);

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

// الحقول الموثّقة جوه سجل الموقّع. `certificate SHA-256 digest` هو الدليل الوحيد على
// توقيع التطبيق؛ الباقي بيانات مرافقة: بصمات SHA-1/MD5، الـDN، خوارزمية المفتاح وحجمه،
// وبصمات المفتاح العام (دي بصمة المفتاح مش بصمة الشهادة). أي اسم خوارزمية تاني
// (`SHA256` أو `SHA 256`) مش موثّق، فالسجل بيرفض بدل ما يتحسب `SHA-256` بالتصحيح.
const DOCUMENTED_ROWS = [
  { kind: 'evidence', source: digestFieldSource(CERTIFICATE_SUBJECT, 'SHA-256', SHA_256_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(CERTIFICATE_SUBJECT, 'SHA-1', SHA_1_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(CERTIFICATE_SUBJECT, 'MD5', MD5_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'SHA-256', SHA_256_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'SHA-1', SHA_1_VALUE) },
  { kind: 'ancillary', source: digestFieldSource(PUBLIC_KEY_SUBJECT, 'MD5', MD5_VALUE) },
  { kind: 'dn', source: `certificate${TOKEN_SEPARATOR}DN:${HORIZONTAL}*([^\\n]*)` },
  { kind: 'ancillary', source: `key${TOKEN_SEPARATOR}algorithm:${HORIZONTAL}*([A-Za-z0-9._-]+)` },
  {
    kind: 'ancillary',
    source: `key${TOKEN_SEPARATOR}size${TOKEN_SEPARATOR}\\(bits\\):${HORIZONTAL}*(-?[0-9]+)`,
  },
].map((row) => ({
  ...row,
  pattern: new RegExp(`^${HORIZONTAL}*(${LABEL_SOURCE})${HORIZONTAL}+${row.source}${HORIZONTAL}*$`),
}));

// سجلات الخلاصة والعدّاد والتحذير. التحذير والمعلومة نصهم حر، وتوقيت source stamp رقم.
const SUMMARY_RECORDS = [
  /^[ \t]*Verifies[ \t]*$/,
  /^[ \t]*Verified using v[0-9]+(?:[.][0-9]+)? scheme \([^()]*\): (?:true|false)[ \t]*$/,
  /^[ \t]*Verified for SourceStamp: (?:true|false)[ \t]*$/,
  /^[ \t]*Source Stamp Timestamp: [0-9]+[ \t]*$/,
];
const FREE_TEXT_RECORD = /^[ \t]*(?:WARNING|INFO): /;
// سطور بداية الـJVM على stderr (مدموج مع المخرجات): الأشكال الموثّقة بس.
const JVM_NOTICE_RECORD =
  /^(?:(?:NOTE: )?Picked up (?:JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS): .*|OpenJDK [0-9]+-Bit Server VM warning: .*)$/;
const BLANK_RECORD = /^[ \t]*$/;

// سطر العدّاد: `Number of signers: 1` بس، واسمه بيقبل أي مسافة أفقية بين كلماته
// (مسافة أو تاب) زي اسم الحقل الموثّق.
const DECLARED_SIGNER_COUNT = new RegExp(
  `^${HORIZONTAL}*Number${HORIZONTAL}+of${HORIZONTAL}+signers:${HORIZONTAL}*([0-9]+)${HORIZONTAL}*$`,
);
// أي سطر بيبدأ بـ`Number` (بعد أي مسافة) ويذكر `signers` بعدها ومش على الشكل الموثّق
// عدّاد تالف مش سطر غايب: النقطتان الناقصة أو المبدّلة، المسافة قبلها، الفاصل الرأسي،
// والقيمة اللي مش رقم كلهم بيتشخّصوا ويرفضوا بدل ما يختفوا من الفحص.
const SIGNER_COUNT_ROW = /^[^\S\n]*Number\b[\s\S]*\bsigners\b/i;

const HEX_64 = /^[0-9A-F]{64}$/;
const MAX_DIAGNOSTIC_LINES = 200;
const MAX_LINE_LENGTH = 200;

// كلمات الـDN: أقصى سلسلة من الحروف والأرقام والشرطة والشرطة السفلية. أي محرف تاني
// (فاصلة، نقطتين، `=`، مسافة) بيفصل بين الكلمات.
const DN_WORD = /[A-Za-z0-9_-]+/g;
const DIGEST_WORD = 'digest';
const PUBLIC_WORD = 'public';
const KEY_WORD = 'key';
// كلمتين الموضوع `public key` لازم تفصلهم مسافة، وإلا هما كلمتين مش موضوع واحد.
const PUBLIC_KEY_GAP = new RegExp(`^${ANY_WHITESPACE}+$`);

// أسماء خوارزميات الهاش المقيّدة (بعد تجريد الفواصل والمسافات): `SHA-256` و`SHA 256` و`SHA3`
// و`BLAKE2b` و`MD5` و`RIPEMD160`. لازم الاسم يحمل رقمه أو متغيّره: `BLAKE` و`GOST` و`Tiger`
// و`Whirlpool` و`SHA` لوحدها كلمات عادية (أسماء ناس وشركات)، والاسم العادي اللي فيه رقم
// (`Tier 2`, `Level2`) مش خوارزمية، فكلهم بيفضلوا نص عادي. الاسم بيتقارن بآخر 1 لـ3 كلمات
// قبل `digest`.
const HASH_ALGORITHM =
  /^(?:sha[0-9]+|md[2-6]|blake(?:2[bs]?|3)[0-9]*|ripemd[0-9]+|sm3|keccak[0-9]+|shake[0-9]+)$/i;
const BARE_HASH_FIELD = /^(?:blake|gost|tiger|whirlpool|sha)$/i;
const MAX_ALGORITHM_WORDS = 3;

// نوع حقل الـDN: اسم مختصر (`CN`, `OU`) أو OID بالنقط (`OID.2.5.4.5` أو `2.5.4.5`).
const DN_ATTRIBUTE_TYPE = /^(?:[A-Za-z][A-Za-z0-9-]*|(?:OID[.])?[0-9]+(?:[.][0-9]+)*)$/i;
const DN_DELIMITERS = new Set([',', '+', ';']);
// التهريب الصحيح في قيمة DN (RFC 4514): backslash + محرف خاص، أو backslash + رقمين hex.
const DN_ESCAPABLE = new Set([',', '+', '"', '\\', '<', '>', ';', '#', '=', ' ']);
const DN_HEX_PAIR = /^[0-9A-Fa-f]{2}$/;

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
 * بنفس الحدود.
 *
 * @param {string} output مخرجات apksigner
 * @returns {string[]} سطور المخرجات
 */
function splitLines(output) {
  const lines = output.split(LINE_BOUNDARY);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/**
 * يعدّي على تهريب واحد في قيمة DN: backslash وبعده محرف خاص (`,+"\<>;#= `) أو رقمين hex.
 *
 * @param {string} text نص الـDN
 * @param {number} index مكان الـbackslash
 * @returns {number} المكان بعد التهريب، أو `-1` لو التهريب مش صحيح
 */
function skipDnEscape(text, index) {
  const next = text[index + 1];
  if (next === undefined) return -1;
  if (DN_ESCAPABLE.has(next)) return index + 2;
  return DN_HEX_PAIR.test(text.slice(index + 1, index + 3)) ? index + 3 : -1;
}

/**
 * يقرا قيمة DN مقتبسة كاملة: من علامة التنصيص الافتتاحية لحد الختامية، والتهريب جوّاها
 * لازم يكون صحيح. القيمة اللي مفيهاش ختامية مرفوضة.
 *
 * @param {string} text نص الـDN
 * @param {number} start مكان علامة التنصيص الافتتاحية
 * @returns {number} المكان بعد علامة التنصيص الختامية، أو `-1` لو القيمة تالفة
 */
function scanQuotedDnValue(text, start) {
  let cursor = start + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === '"') return cursor + 1;
    cursor = char === '\\' ? skipDnEscape(text, cursor) : cursor + 1;
    if (cursor < 0) return -1;
  }
  return -1;
}

/**
 * يقرا قيمة DN من غير تنصيص لحد أول فاصل غير مهرّب. علامة تنصيص غير مهرّبة جوّه القيمة
 * (مش في أولها) أو تهريب غلط بيرفضوها.
 *
 * @param {string} text نص الـDN
 * @param {number} start أول محرف في القيمة
 * @returns {number} مكان الفاصل (أو آخر النص)، أو `-1` لو القيمة تالفة
 */
function scanBareDnValue(text, start) {
  let cursor = start;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === '"') return -1;
    if (DN_DELIMITERS.has(char)) break;
    cursor = char === '\\' ? skipDnEscape(text, cursor) : cursor + 1;
    if (cursor < 0) return -1;
  }
  return cursor;
}

/**
 * يرجّع مكان أول محرف مش مسافة أفقية (مسافة أو تاب) من `start`.
 *
 * @param {string} text النص
 * @param {number} start مكان البداية
 * @returns {number} مكان أول محرف مش مسافة، أو طول النص
 */
function skipSpaces(text, start) {
  let cursor = start;
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1;
  return cursor;
}

/**
 * يفك قيمة الـDN لقيم حقولها (`type=value`)، أو يرجّع `null` لو مش مفكوك. الفاصل
 * المهرّب (بعده backslash) أو اللي جوّه قيمة مقتبسة مش فاصل بين الحقول. القيمة المقتبسة
 * لازم تتقفل وما يجيش بعدها غير فاصل، والتهريب لازم يكون صحيح. مرور واحد على النص.
 *
 * @param {string} text نص الـDN بعد `certificate DN:`
 * @returns {string[] | null} قيم الحقول، أو `null` لو شكل الـDN مش مفهوم
 */
function parseDnValues(text) {
  const values = [];
  if (text.trim() === '') return values;
  let index = 0;
  while (index <= text.length) {
    const equals = text.indexOf('=', index);
    if (equals < 0 || !DN_ATTRIBUTE_TYPE.test(text.slice(index, equals).trim())) return null;
    const start = equals + 1;
    const opening = skipSpaces(text, start);
    let end;
    if (text[opening] === '"') {
      const closed = scanQuotedDnValue(text, opening);
      if (closed < 0) return null;
      end = skipSpaces(text, closed);
      if (end < text.length && !DN_DELIMITERS.has(text[end])) return null;
    } else {
      end = scanBareDnValue(text, start);
      if (end < 0) return null;
    }
    values.push(text.slice(start, end));
    if (end === text.length) return values;
    index = end + 1;
  }
  return null;
}

/**
 * هل آخر كلمات النافذة (1 لـ3) بتكوّن اسم خوارزمية هاش معروف؟
 *
 * @param {string[]} words آخر كلمات الحقل بعد الموضوع، من غير فواصل
 * @returns {boolean} هل فيه اسم هاش معروف في آخر النافذة
 */
function endsWithHashName(words) {
  let name = '';
  for (let index = words.length - 1; index >= 0; index -= 1) {
    name = words[index] + name;
    if (HASH_ALGORITHM.test(name)) return true;
  }
  return false;
}

/**
 * هل جوّه قيمة حقل الـDN ده فيه حقل بصمة مدسوس؟
 *
 * التسلسل المدسوس: موضوع (`certificate` أو `public key`) في أي مكان قبل، وبعده اسم
 * خوارزمية هاش معروف (1 لـ3 كلمات) مباشرة قبل كلمة `digest`. الاسم العادي (`Tier 2`,
 * `Services`) مش خوارزمية، فالنص العادي بيمرّ. المسح خطّي: كلمة بكلمة، والنافذة محدودة
 * بـ`MAX_ALGORITHM_WORDS` وبتتحسب مرة عند كل كلمة جديدة، فتكرار `digest` ما بيعيدش مسح
 * اللي قبله.
 *
 * @param {string} value قيمة حقل واحد من حقول الـDN
 * @returns {boolean} هل فيه حقل بصمة مدسوس
 */
function hasInjectedDigestField(value) {
  let subjectSeen = false;
  let words = [];
  let hashNamed = false;
  let previousLower = '';
  let previousEnd = 0;
  for (const match of value.matchAll(DN_WORD)) {
    const word = match[0];
    const lower = word.toLowerCase();
    const gap = value.slice(previousEnd, match.index);
    previousEnd = match.index + word.length;
    if (lower === DIGEST_WORD) {
      if (subjectSeen && hashNamed) return true;
      if (
        subjectSeen &&
        BARE_HASH_FIELD.test(words.at(-1) ?? '') &&
        /^[ \t]*[:=]/.test(value.slice(previousEnd))
      ) {
        return true;
      }
    } else if (
      lower === CERTIFICATE_SUBJECT ||
      (lower === KEY_WORD && previousLower === PUBLIC_WORD && PUBLIC_KEY_GAP.test(gap))
    ) {
      subjectSeen = true;
      words = [];
      hashNamed = false;
    } else if (subjectSeen) {
      words.push(word.replace(/[^A-Za-z0-9]/g, ''));
      if (words.length > MAX_ALGORITHM_WORDS) words.shift();
      hashNamed = endsWithHashName(words);
    }
    previousLower = lower;
  }
  return false;
}

/**
 * هل قيمة الـDN ده مفكوكة وخالية من حقل بصمة مدسوس؟
 *
 * @param {string} text نص الـDN
 * @returns {boolean} هل الـDN بيانات مرافقة سليمة
 */
function isStructuredDn(text) {
  const values = parseDnValues(text);
  return values !== null && !values.some(hasInjectedDigestField);
}

/**
 * يصنّف سجل الموقّع الموثّق: بصمة توقيع، بيانات مرافقة، أو غير معروف.
 *
 * @param {string} line سطر مخرجات apksigner
 * @returns {{ kind: 'evidence' | 'ancillary' | 'unknown', label: string, value: string }} تصنيف السطر
 */
function classifySignerRow(line) {
  for (const row of DOCUMENTED_ROWS) {
    const match = row.pattern.exec(line);
    if (match === null) continue;
    const label = match[1];
    const value = match[2] ?? '';
    // الـDN لازم يتفك لحقول من غير حقل بصمة مدسوس (يشمل شهادة source stamp كمان).
    if (row.kind === 'dn') {
      return { kind: isStructuredDn(value) ? 'ancillary' : 'unknown', label, value };
    }
    // شهادة source stamp شهادة Google مش توقيع التطبيق، فحقلاتها مرافقة.
    if (SOURCE_STAMP_LABEL.test(label)) return { kind: 'ancillary', label, value };
    return { kind: row.kind, label, value };
  }
  return { kind: 'unknown', label: '', value: '' };
}

/**
 * يصنّف سطر واحد من المخرجات لسجل موثّق. أي سطر مش فاضي ومش من السجلات الموثّقة
 * `unknown`، حتى لو مفيهوش كلمة بصمة.
 *
 * @param {string} line سطر مخرجات apksigner
 * @returns {{ kind: string, label?: string, value?: string }} تصنيف السجل
 */
function classifyRecord(line) {
  if (line.length > MAX_RECORD_LENGTH) return { kind: 'unknown' };
  if (BLANK_RECORD.test(line)) return { kind: 'blank' };
  if (SUMMARY_RECORDS.some((pattern) => pattern.test(line))) return { kind: 'summary' };
  const declared = DECLARED_SIGNER_COUNT.exec(line);
  if (declared) return { kind: 'count', value: declared[1] };
  if (FREE_TEXT_RECORD.test(line) || JVM_NOTICE_RECORD.test(line)) return { kind: 'warning' };
  const row = classifySignerRow(line);
  if (row.kind !== 'unknown') return row;
  return { kind: SIGNER_COUNT_ROW.test(line) ? 'badCount' : 'unknown' };
}

/**
 * يمسح السطور مرة واحدة ويجمّع كل اللي الفحص محتاجه: البصمات والسجلات التالفة وعدّاد
 * الموقّعين المعلن وأرقام الموقّعين المرقّمين.
 *
 * @param {string[]} lines سطور مخرجات apksigner
 * @returns {{ digests: string[], malformed: number, requiresCount: boolean, declaredCounts: string[], countMalformed: boolean, signerNumbers: Set<string> }} نتيجة المسح
 */
function scanRecords(lines) {
  const scan = {
    digests: [],
    malformed: 0,
    requiresCount: false,
    declaredCounts: [],
    countMalformed: false,
    signerNumbers: new Set(),
  };
  let records = 0;
  for (const line of lines) {
    // السطر الفاضي الفعلي سجل برضه: مخرجات من ملايين السطور الفاضية بتتعدّ وبتترفض.
    records += 1;
    if (records > MAX_RECORDS) {
      scan.malformed += 1;
      break;
    }
    const record = classifyRecord(line);
    if (record.kind === 'blank') continue;
    if (record.kind === 'count') scan.declaredCounts.push(record.value);
    else if (record.kind === 'badCount') scan.countMalformed = true;
    else if (record.kind === 'unknown') scan.malformed += 1;
    else if (record.kind === 'evidence' || record.kind === 'ancillary') collectSigner(scan, record);
  }
  return scan;
}

/**
 * يسجّل سجل موقّع موثّق في نتيجة المسح: رقم الموقّع القديم، والبصمة لو دليل.
 *
 * @param {{ digests: string[], requiresCount: boolean, signerNumbers: Set<string> }} scan نتيجة المسح
 * @param {{ kind: string, label: string, value: string }} record سجل الموقّع
 * @returns {void}
 */
function collectSigner(scan, record) {
  const numbered = NUMBERED_SIGNER_LABEL.exec(record.label);
  if (numbered) scan.signerNumbers.add(numbered[1]);
  if (
    !numbered &&
    !LEGACY_SIGNER_LABEL.test(record.label) &&
    !SOURCE_STAMP_LABEL.test(record.label)
  ) {
    scan.requiresCount = true;
  }
  if (record.kind !== 'evidence') return;
  scan.digests.push(canonicalDigest(record.value));
}

/**
 * يستخرج بصمات SHA-256 لشهادات التوقيع من مخرجات apksigner.
 *
 * @param {string} output مخرجات `apksigner verify --print-certs` (stdout و stderr)
 * @returns {{ digests: string[], malformed: number, requiresCount: boolean }} البصمات وعدد السجلات التالفة وحاجة العدّاد
 */
export function parseSignerDigests(output) {
  if (output.length > MAX_INPUT_LENGTH) return { digests: [], malformed: 1, requiresCount: false };
  const { digests, malformed, requiresCount } = scanRecords(splitLines(output));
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
  const truncated = output.length > DIAGNOSTIC_SOURCE_LIMIT;
  const shown = diagnosticLinesFrom(
    splitLines(truncated ? output.slice(0, DIAGNOSTIC_SOURCE_LIMIT) : output),
  );
  if (truncated) {
    shown.push(
      `... the output is longer than ${DIAGNOSTIC_SOURCE_LIMIT} characters; the rest was not shown`,
    );
  }
  return shown;
}

/**
 * نفس `diagnosticLines` بس على سطور جاهزة.
 *
 * @param {string[]} lines سطور مخرجات apksigner
 * @returns {string[]} سطور التشخيص
 */
function diagnosticLinesFrom(lines) {
  // القص قبل التعقيم: السطر الطويل ما بيتعقّمش كله، وكل سطر معروض حده 200 محرف خام.
  const shown = lines.slice(0, MAX_DIAGNOSTIC_LINES).map((line) =>
    neutralizeControlChars(line.slice(0, MAX_LINE_LENGTH))
      .replace(/::|##\[/g, (marker) => `\\x${marker.charCodeAt(0).toString(16)}${marker.slice(1)}`)
      .slice(0, MAX_LINE_LENGTH),
  );
  if (lines.length > MAX_DIAGNOSTIC_LINES) {
    shown.push(
      `... ${lines.length - MAX_DIAGNOSTIC_LINES} more line(s) were not shown (the output is limited to ${MAX_DIAGNOSTIC_LINES} lines)`,
    );
  }
  return shown;
}

/**
 * بيتأكد إن `apksigner` report توقيع واحد بس، بدليل إيجابي صريح: عدّاد معلن واحد بالظبط
 * `Number of signers: 1` (تكراره مرفوض حتى لو متطابق)، أو من غير عدّاد `Signer #1`
 * صريح من غير أسماء مخططات جديدة. سجل من غير رقم لوحده مش دليل. أي عدّاد تاني أو ترقيم
 * أكبر من واحد أو سطر عدّاد تالف = رفض.
 *
 * @param {{ requiresCount: boolean, declaredCounts: string[], countMalformed: boolean, signerNumbers: Set<string> }} scan نتيجة مسح السجلات
 * @returns {boolean} هل التوقيع واحد
 */
function reportsSingleSigner(scan) {
  if (scan.countMalformed || scan.declaredCounts.length > 1) return false;
  if (scan.declaredCounts.length === 1) {
    if (scan.declaredCounts[0] !== '1') return false;
  } else if (scan.requiresCount || !scan.signerNumbers.has('1')) {
    return false;
  }
  return [...scan.signerNumbers].every((number) => number === '1');
}

/**
 * نتيجة الفشل لما المدخل أكبر من الحد (أو اتقطع عند القراءة): بيترفض من غير تقسيم.
 *
 * @param {string} output اللي اتقرا من المخرجات (ممكن يكون مقطوع)
 * @returns {{ code: number, message: string, diagnostic: string[] }} النتيجة
 */
function oversizeFailure(output) {
  return {
    code: 1,
    message: `the apksigner output is larger than ${MAX_INPUT_LENGTH} characters (not a real apksigner output)`,
    diagnostic: diagnosticLines(output),
  };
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
 * @param {{ inputTruncated?: boolean }} [options] `inputTruncated`: القراءة وقفت عند حد المدخل
 * @returns {{ code: number, apkDigest?: string, message: string, diagnostic: string[] }} النتيجة
 */
export function checkApkSigner(output, expected, options = {}) {
  const want = canonicalDigest(expected);
  if (!HEX_64.test(want)) {
    return {
      code: 1,
      message: 'the expected keystore fingerprint is empty or not a SHA-256 value',
      diagnostic: [],
    };
  }
  if (options.inputTruncated === true || output.length > MAX_INPUT_LENGTH) {
    return oversizeFailure(output);
  }
  const lines = splitLines(output);
  const scan = scanRecords(lines);
  const diagnostic = diagnosticLinesFrom(lines);
  const notSingle = { code: 1, message: 'apksigner did not report a single signer', diagnostic };
  if (scan.countMalformed) return notSingle;
  if (scan.digests.length === 0) return missingDigestFailure(scan.malformed, diagnostic);
  if (!reportsSingleSigner(scan)) return notSingle;
  const distinct = [...new Set(scan.digests)];
  if (distinct.length !== 1 || scan.malformed > 0) {
    return distinctCertificatesFailure(distinct.length, scan.malformed, diagnostic);
  }
  if (distinct[0] !== want) return fingerprintMismatchFailure(distinct[0], want, diagnostic);
  return {
    code: 0,
    apkDigest: distinct[0],
    message: 'the APK signer matches the keystore certificate',
    diagnostic,
  };
}

/**
 * يقرا stdin لحد `MAX_INPUT_LENGTH` بايت بس، ويقف بعده بدل ما يحمّل مدخل من غير سقف.
 *
 * @returns {Promise<{ text: string, truncated: boolean }>} اللي اتقرا، وهل اتقطع
 */
async function readBoundedStdin() {
  const chunks = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of process.stdin) {
    const room = MAX_INPUT_LENGTH - size;
    if (chunk.length > room) {
      chunks.push(chunk.subarray(0, room));
      truncated = true;
      break;
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const command = process.argv[2];
  if (command === 'dump') {
    const { text, truncated } = await readBoundedStdin();
    for (const line of diagnosticLines(text)) process.stderr.write(`  apksigner: ${line}\n`);
    if (truncated) {
      process.stderr.write(
        `  apksigner: ... the input is longer than ${MAX_INPUT_LENGTH} bytes; the rest was not read\n`,
      );
    }
  } else if (command === 'check') {
    const { text, truncated } = await readBoundedStdin();
    const verification = checkApkSigner(text, process.argv[3] ?? '', { inputTruncated: truncated });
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
