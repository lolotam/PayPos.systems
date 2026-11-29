#!/usr/bin/env node
// بوابة بصمة التوقيع المعتمدة لنسخة `staging` (#1398، O-6). بتقرا الإعداد العام بنفس الـrenderer
// اللي بينشر مستند الـApp Links (`apps/pos/scripts/render-assetlinks.mjs`)، فشكل الملف وتوحيد
// البصمة بيتحكموا من مكان واحد: ملف مش مطابق للـschema بيرفض هنا زي ما بيرفض في البناء.
//
//   require            ← يفشل لو مفيش بصمة معتمدة (قبل أي سر).
//   contains <SHA-256> ← يفشل لو البصمة مش واحدة من المعتمدة (بعد حساب بصمة الشهادة).

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AssetlinksConfigError,
  normalizeFingerprint,
  readConfig,
} from '../../apps/pos/scripts/render-assetlinks.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG_DIR = join(REPO_ROOT, 'apps', 'pos', 'assetlinks');

/**
 * البصمات المعتمدة لنسخة staging بعد فحص الـschema والتوحيد. قائمة فاضية ما بتتعتبرش معتمدة.
 *
 * @param {string} configDir مجلد إعداد assetlinks
 * @returns {string[]} بصمات بالشكل الموحّد (hex كبير بنقطتين)
 */
export function approvedFingerprints(configDir = CONFIG_DIR) {
  return readConfig(configDir, 'staging').fingerprints;
}

/**
 * ينفّذ أمر البوابة ويرجع كود الخروج ورسالته. الرسالة ما بتحملش غير بصمات عامة.
 *
 * @param {string[]} args الأمر ثم وسيطه
 * @param {string} configDir مجلد إعداد assetlinks
 * @returns {{ code: number, message: string }} النتيجة
 */
export function runGate(args, configDir = CONFIG_DIR) {
  const [command, candidate] = args;
  try {
    const approved = approvedFingerprints(configDir);
    if (approved.length === 0) {
      return {
        code: 1,
        message: 'staging.json has no approved fingerprint; nothing may be signed',
      };
    }
    if (command === 'require') {
      return { code: 0, message: `${approved.length} approved fingerprint(s)` };
    }
    if (command === 'contains') {
      const normalized = normalizeFingerprint(candidate ?? '');
      return approved.includes(normalized)
        ? { code: 0, message: 'the fingerprint is approved' }
        : { code: 1, message: 'the fingerprint is not one of the approved staging fingerprints' };
    }
    return { code: 2, message: 'usage: staging-fingerprint-gate.mjs require | contains <SHA-256>' };
  } catch (error) {
    if (error instanceof AssetlinksConfigError) {
      return { code: 1, message: error.message };
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, message } = runGate(process.argv.slice(2));
  (code === 0 ? process.stdout : process.stderr).write(`staging fingerprint gate: ${message}\n`);
  process.exitCode = code;
}
