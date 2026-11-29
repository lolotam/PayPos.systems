#!/usr/bin/env node
// فحص شهادة توقيع الـAPK لنسخة `staging` من مخرجات `apksigner verify --print-certs` (#1398، O-6).
// الفحص بيفرّق بين ثلاث حالات بدل رسالة واحدة: البصمة مش موجودة/مش مقروءة، أكتر من توقيع،
// أو بصمة مختلفة عن بصمة المفتاح المعتمد. المساواة المطلوبة ما بتتخفّفش: أي حالة غير
// المساواة التامة بتفشل. كل اللي بيتطبع بصمات شهادة عامة وسطور apksigner العامة، ومفيش سر.
//
//   check <KEYSTORE_SHA-256>  ← بيقرا مخرجات apksigner من stdin، ويطبع بصمة الـAPK (hex كبير
//                               من غير نقطتين) على stdout لو طابقت، وإلا يفشل بتشخيص على stderr.

import { pathToFileURL } from 'node:url';

// صيغتين معروفتين لنفس السطر: `Signer #1 certificate ...` والصيغة اللي فيها مدى النسخ
// `Signer (minSdkVersion=24, maxSdkVersion=...) certificate ...`.
const DIGEST_LINE =
  /^\s*Signer (?:#\d+|\(minSdkVersion=\d+(?:, maxSdkVersion=\d+)?\)) certificate SHA-256 digest:\s*(.*?)\s*$/i;
const HEX_64 = /^[0-9A-F]{64}$/;
const PUBLIC_LINE = /^\s*(Signer\b|WARNING|ERROR|DOES NOT VERIFY|Number of signers|Verif)/i;
const MAX_ECHO_LINES = 20;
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
 * يستخرج بصمات SHA-256 لشهادات التوقيع من مخرجات apksigner.
 *
 * @param {string} output مخرجات `apksigner verify --print-certs` (stdout و stderr)
 * @returns {{ digests: string[], malformed: number }} البصمات الصالحة وعدد سطور البصمة التالفة
 */
export function parseSignerDigests(output) {
  const digests = [];
  let malformed = 0;
  for (const line of output.split(/\r?\n/)) {
    const match = DIGEST_LINE.exec(line);
    if (match === null) continue;
    const value = match[1];
    const digest = canonicalDigest(value);
    if (!/\s/.test(value) && HEX_64.test(digest)) digests.push(digest);
    else malformed += 1;
  }
  return { digests, malformed };
}

/**
 * سطور apksigner العامة اللي بتفيد التشخيص، بطول وعدد محدودين.
 *
 * @param {string} output مخرجات apksigner
 * @returns {string[]} سطور مقصوصة
 */
export function publicEcho(output) {
  return output
    .split(/\r?\n/)
    .filter((line) => PUBLIC_LINE.test(line))
    .slice(0, MAX_ECHO_LINES)
    .map((line) => line.trim().slice(0, MAX_LINE_LENGTH));
}

/**
 * يقارن توقيع الـAPK ببصمة المفتاح المعتمد، ويفرّق بين أسباب الفشل.
 *
 * @param {string} output مخرجات apksigner
 * @param {string} expected بصمة شهادة المفتاح (SHA-256)
 * @returns {{ code: number, apkDigest?: string, message: string, echo: string[] }} النتيجة
 */
export function checkApkSigner(output, expected) {
  const want = canonicalDigest(expected);
  if (!HEX_64.test(want)) {
    return {
      code: 1,
      message: 'the expected keystore fingerprint is empty or not a SHA-256 value',
      echo: [],
    };
  }
  const { digests, malformed } = parseSignerDigests(output);
  const echo = publicEcho(output);
  const counts = [...output.matchAll(/^\s*Number of signers:\s*([^\r\n]*)/gim)];
  const signerNumbers = new Set(
    [...output.matchAll(/^\s*Signer #(\d+)\b/gim)].map((match) => match[1]),
  );
  if (signerNumbers.size > 1 || counts.some((match) => match[1].trim() !== '1')) {
    return { code: 1, message: 'apksigner did not report a single signer', echo };
  }
  if (digests.length === 0) {
    const why = malformed > 0 ? 'unparsable' : 'missing';
    return {
      code: 1,
      message: `the apksigner output has a ${why} signer certificate SHA-256 digest (apksigner output format or verification problem, not a certificate mismatch)`,
      echo,
    };
  }
  const distinct = [...new Set(digests)];
  if (distinct.length !== 1 || malformed > 0) {
    return {
      code: 1,
      message: `expected exactly one signer certificate, found ${distinct.length} distinct (${malformed} unparsable): ${distinct.join(', ')}`,
      echo,
    };
  }
  if (distinct[0] !== want) {
    return {
      code: 1,
      message: `signer certificate mismatch: apk=${distinct[0]} keystore=${want}`,
      echo,
    };
  }
  return {
    code: 0,
    apkDigest: distinct[0],
    message: 'the APK signer matches the keystore certificate',
    echo,
  };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== 'check') {
    process.stderr.write(
      'usage: staging-apk-signer.mjs check <KEYSTORE_SHA-256> < apksigner-output\n',
    );
    process.exit(2);
  }
  const result = checkApkSigner(await readStdin(), process.argv[3] ?? '');
  if (result.code === 0) {
    process.stdout.write(`${result.apkDigest}\n`);
  } else {
    process.stderr.write(`staging apk signer: ${result.message}\n`);
    for (const line of result.echo) process.stderr.write(`  apksigner: ${line}\n`);
  }
  process.exitCode = result.code;
}
