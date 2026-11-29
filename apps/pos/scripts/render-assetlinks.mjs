#!/usr/bin/env node
// render-assetlinks — ينشر مستندات ارتباط التطبيق اللي بيقدّمها الـPOS host (#1398، O-6).
// الإعدادات في `apps/pos/assetlinks/` **إعداد عام مش سري**: بصمة SHA-256 بتاعت شهادة التوقيع
// عامة بطبيعتها — بتبقى جوه كل APK متوقّع — فاللي بيتكتب هناك بيتقرا من أي حد.
// إعداد مفيهوش بصمة معتمدة بينشر ولا مستند، فالـhost بيرد 404 لحد ما المالك يوافق على بصمة.
// الـrenderer بيرفض أي إعداد باسم تطبيق تاني، لأن id غلط بيسمّح لتطبيق تاني على الـhost.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(HERE, '..');
const CONFIG_DIR = join(PACKAGE_ROOT, 'assetlinks');
const OUT_DIR = join(PACKAGE_ROOT, 'dist');

/**
 * الـapplication id بتاع كل نسخة بناء، متطابق مع `apps/business/capacitor.config.ts` و
 * `apps/business/android/app/build.gradle`. الـid مش بيتغيرش بعد أول رفع للمتجر، فالـrenderer
 * بيقارن كل إعداد بالجدول ده بدل ما يثق في الملف، واختبار بيراقب إن الجدولين متطابقين.
 */
export const EXPECTED_PACKAGE_NAMES = {
  staging: 'systems.pospay.business.staging',
  production: 'systems.pospay.business',
};

/** النسخ اللي الـhost بيقدر يخدمها، ولكل واحدة مستندها. */
const FLAVOURS = Object.keys(EXPECTED_PACKAGE_NAMES);

const FINGERPRINT = /^[0-9A-F]{64}$/;
const TEAM_ID = /^[A-Z0-9]{10}$/;

/** إعداد الـrenderer بيرفضه: البناء بيفشل بدل ما ينشر مستند غلط. */
export class AssetlinksConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AssetlinksConfigError';
  }
}

/**
 * يوحّد شكل البصمة الواحدة للشكل اللي الـAndroid verifier بيقراه: hex بـ64 حرف مقسّم
 * بنقطتين. الشكلين (hex عادي أو بنقطتين) بيتقبلوا، لأن المالك ممكن ينسخ أي واحد منهم من
 * `keytool` أو من Play Console.
 */
export function normalizeFingerprint(value) {
  if (typeof value !== 'string') {
    throw new AssetlinksConfigError('a fingerprint must be a string');
  }
  const compact = value.replaceAll(':', '').trim().toUpperCase();
  if (!FINGERPRINT.test(compact)) {
    throw new AssetlinksConfigError(`not a SHA-256 fingerprint: ${JSON.stringify(value)}`);
  }
  return compact.match(/.{2}/g).join(':');
}

/** يقرأ ملف الإعداد ويرفض أي ملف مش JSON. */
function readConfigFile(configDir, flavour) {
  try {
    return JSON.parse(readFileSync(join(configDir, `${flavour}.json`), 'utf8'));
  } catch (error) {
    throw new AssetlinksConfigError(`cannot read the ${flavour} config: ${error.message}`);
  }
}

/** بيتأكد إن الإعداد بياسم التطبيق بتاعه هو، مش تطبيق تاني. */
function validateIdentity(raw, flavour, expected) {
  if (raw.packageName !== expected) {
    throw new AssetlinksConfigError(
      `the ${flavour} config names packageName ${JSON.stringify(raw.packageName)}, expected ${expected}`,
    );
  }
  if (raw.bundleId !== expected) {
    throw new AssetlinksConfigError(
      `the ${flavour} config names bundleId ${JSON.stringify(raw.bundleId)}, expected ${expected}`,
    );
  }
}

/** بيتأكد إن بصمات التوقيع شكلها SHA-256 وبلا تكرار. */
function validateFingerprints(raw, flavour) {
  if (!Array.isArray(raw.sha256CertFingerprints)) {
    throw new AssetlinksConfigError(`the ${flavour} config has no sha256CertFingerprints list`);
  }
  const fingerprints = raw.sha256CertFingerprints.map((value) => normalizeFingerprint(value));
  if (new Set(fingerprints).size !== fingerprints.length) {
    throw new AssetlinksConfigError(`the ${flavour} config repeats a fingerprint`);
  }
  return fingerprints;
}

/** بيتأكد إن قيم Apple شكلها Team ID وقائمة مسارات. */
function validateAppleValues(raw, flavour) {
  if (typeof raw.appleTeamId !== 'string') {
    throw new AssetlinksConfigError(`the ${flavour} config has no appleTeamId string`);
  }
  if (raw.appleTeamId !== '' && !TEAM_ID.test(raw.appleTeamId)) {
    throw new AssetlinksConfigError(
      `the ${flavour} config has an appleTeamId that is not a 10-character Apple Team ID`,
    );
  }
  if (!Array.isArray(raw.applePaths) || raw.applePaths.some((value) => !value.startsWith('/'))) {
    throw new AssetlinksConfigError(
      `the ${flavour} config has an applePaths list that is not paths`,
    );
  }
  if (raw.appleTeamId !== '' && raw.applePaths.length === 0) {
    throw new AssetlinksConfigError(`the ${flavour} config publishes an empty applePaths list`);
  }
}

/**
 * يقرأ إعداد نسخة ويفحص كل قاعدة ممكن تخلّي الملف يسمّح لتطبيق غلط: الـid، وشكل البصمات،
 * وشكل قيم Apple. قائمة بصمات فاضية مش خطأ — دي الحالة اللي ما بتنشرش حاجة.
 *
 * النتيجة بتتبني من الحقول المفحوصة بس: أي حقل تاني في JSON (زي `flavour` مدسوس) بيتشال
 * ومينفعش يغيّر اسم الملف اللي بيتنشر أو هوية التطبيق.
 */
export function readConfig(configDir, flavour) {
  const expected = EXPECTED_PACKAGE_NAMES[flavour];
  if (expected === undefined) {
    throw new AssetlinksConfigError(`unknown flavour: ${flavour}`);
  }
  const raw = readConfigFile(configDir, flavour);
  validateIdentity(raw, flavour, expected);
  const fingerprints = validateFingerprints(raw, flavour);
  validateAppleValues(raw, flavour);
  return {
    flavour,
    packageName: raw.packageName,
    bundleId: raw.bundleId,
    fingerprints,
    appleTeamId: raw.appleTeamId,
    applePaths: [...raw.applePaths],
  };
}

/** مستند Digital Asset Links اللي الـAndroid verifier بيقراه. */
function renderAssetlinks(config) {
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: config.packageName,
        sha256_cert_fingerprints: config.fingerprints,
      },
    },
  ];
}

/**
 * مستند Apple association، ومساراته بتخلي الـUniversal Links على شاشات الموظفة بس.
 *
 * الشكل الحديث بتاع Apple: `appIDs` مع `components`. الشكل القديم (`appID` + `paths`) مالوش
 * مكان جنب `appIDs`، فالمزيج بين الاتنين مستند مش صحيح.
 */
function renderAppleAssociation(config) {
  return {
    applinks: {
      details: [
        {
          appIDs: [`${config.appleTeamId}.${config.bundleId}`],
          components: config.applePaths.map((path) => ({ '/': path })),
        },
      ],
    },
  };
}

/**
 * يكتب مستندات النسخة في جذر الويب. النسخة اللي مفيهاش بصمة معتمدة ما بتكتبش حاجة: غياب
 * الملف هو اللي بيخلّي الـhost يرد 404.
 */
function writeDocuments(config, outDir) {
  const wellKnown = join(outDir, '.well-known');
  const written = [];
  if (config.fingerprints.length > 0) {
    mkdirSync(wellKnown, { recursive: true });
    const name = `assetlinks.${config.flavour}.json`;
    writeFileSync(
      join(wellKnown, name),
      `${JSON.stringify(renderAssetlinks(config), null, 2)}\n`,
      'utf8',
    );
    written.push(`.well-known/${name}`);
  }
  if (config.appleTeamId !== '') {
    mkdirSync(wellKnown, { recursive: true });
    const name = `apple-app-site-association.${config.flavour}.json`;
    writeFileSync(
      join(wellKnown, name),
      `${JSON.stringify(renderAppleAssociation(config), null, 2)}\n`,
      'utf8',
    );
    written.push(`.well-known/${name}`);
  }
  return written;
}

/**
 * ينشر مستندات كل النسخ ويقول إيه اللي اتنشر. المجلد بيتفضّى الأول، فمستند مش معتمد
 * تاني بيقف يتقدّم: غياب الملف هو اللي بيخلّي الـhost يرد 404، وملف قديم كان هيفضل يرد
 * 200 لصمة محدش وافق عليها.
 */
export function renderAll(configDir, outDir) {
  rmSync(join(outDir, '.well-known'), { recursive: true, force: true });
  const written = [];
  for (const flavour of FLAVOURS) {
    written.push(...writeDocuments(readConfig(configDir, flavour), outDir));
  }
  return written;
}

/** ينشر مستندات النسخ من إعداد المستودع في جذر بناء الـPOS. */
export function main() {
  const written = renderAll(CONFIG_DIR, OUT_DIR);
  if (written.length === 0) {
    console.log('no association document is approved yet: the POS host answers 404 for them');
    return;
  }
  console.log(`published ${written.join(', ')}`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`assetlinks: ${error.message}\n`);
    process.exitCode = 1;
  }
}
