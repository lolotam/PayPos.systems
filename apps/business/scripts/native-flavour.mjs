// فحص النسخة المتزامنة (#565): الـ appId اللي جوه capacitor.config.json لازم يطابق الـ id
// الأصلي للنسخة دي (Android applicationId أو iOS bundle id)، وإلا البناء بيطلع بتطبيق الغلط.
// الفحص ده بينادي من Android (Gradle) ومن iOS (build phase)، فمصدر القاعدة واحد.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * قراءة الـ appId المتزامن من ملف Capacitor.
 *
 * @param {string} configPath مسار ملف capacitor.config.json
 * @returns {{ ok: true, appId: string } | { ok: false, message: string }}
 */
export function readSyncedAppId(configPath) {
  if (!existsSync(configPath)) {
    return {
      ok: false,
      message: `the synced capacitor.config.json is missing at ${configPath}; run sync:staging or sync:production first`,
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    return {
      ok: false,
      message: `the synced capacitor.config.json could not be read: ${error.message}`,
    };
  }
  const appId = typeof parsed?.appId === 'string' ? parsed.appId : '';
  return { ok: true, appId };
}

/**
 * مطابقة الـ appId المتزامن بالـ id الأصلي للنسخة.
 *
 * @param {{ syncedAppId: string, expectedAppId: string }} ids الـ id المتزامن والـ id الأصلي
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function checkSyncedAppId({ syncedAppId, expectedAppId }) {
  if (syncedAppId === '') {
    return { ok: false, message: 'the synced capacitor.config.json has no appId' };
  }
  if (syncedAppId !== expectedAppId) {
    return {
      ok: false,
      message: `the synced capacitor.config.json appId '${syncedAppId}' does not match the native app id '${expectedAppId}'`,
    };
  }
  return { ok: true };
}

/**
 * فحص سطر الأوامر: بيطبع سبب الرفض على stderr وبيرجع كود خروج 1، فبناء الـ native يقف.
 *
 * @param {string[]} argv معاملات الأمر بعد اسم السكربت
 * @returns {number} كود الخروج
 */
export function runCheck(argv) {
  const configPath = argumentValue(argv, '--config');
  const expectedAppId = argumentValue(argv, '--expected');
  if (configPath === null || expectedAppId === null) {
    process.stderr.write(
      'Usage: node native-flavour.mjs --config <capacitor.config.json> --expected <app id>\n',
    );
    return 2;
  }
  const read = readSyncedAppId(configPath);
  if (!read.ok) {
    process.stderr.write(`error: ${read.message}\n`);
    return 1;
  }
  const check = checkSyncedAppId({ syncedAppId: read.appId, expectedAppId });
  if (!check.ok) {
    process.stderr.write(`error: ${check.message}\n`);
    return 1;
  }
  return 0;
}

function argumentValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1 || index + 1 >= argv.length) return null;
  return argv[index + 1];
}

const entryPath = process.argv[1];
const isMain =
  import.meta.main ??
  (entryPath !== undefined &&
    existsSync(entryPath) &&
    import.meta.url === pathToFileURL(realpathSync(entryPath)).href);
if (isMain) process.exit(runCheck(process.argv.slice(2)));
