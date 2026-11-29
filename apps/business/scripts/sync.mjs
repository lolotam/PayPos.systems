import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// نسخة البناء (flavour) بتتنقل كمتغير بيئة، مش كوسيط في السطر: كده نفس الأمر بيشتغل على
// ويندوز ولينكس.
const ORIGINS = {
  staging: 'https://api.staging.pospay.systems',
  production: 'https://api.pospay.systems',
};

/**
 * بيتأكد قبل cap sync إن أصول الويب المبنية جوّه dist-native تابعة للـ flavour المطلوب فقط (#565).
 *
 * @param {'staging' | 'production'} name نسخة البناء المطلوبة
 * @param {string} assets مسار مجلد الأصول المبنية
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function validateBuiltFlavour(
  name,
  assets = fileURLToPath(new URL('../../pos/dist-native/assets', import.meta.url)),
) {
  const rebuild = `VITE_API_URL=${ORIGINS[name]} FLAVOUR=${name} pnpm --filter @pospay/pos build:native`;
  if (!existsSync(assets)) {
    return {
      ok: false,
      message: `${name}: no dist-native build found. Rebuild with: ${rebuild}\n`,
    };
  }
  const other = name === 'staging' ? 'production' : 'staging';
  let found = false;
  for (const file of readdirSync(assets)) {
    if (!file.endsWith('.js')) continue;
    const source = readFileSync(join(assets, file), 'utf8');
    if (source.includes(ORIGINS[other])) {
      return {
        ok: false,
        message: `${name}: dist-native holds the ${other} build. Rebuild with: ${rebuild}\n`,
      };
    }
    if (source.includes(ORIGINS[name])) found = true;
  }
  if (!found) {
    return {
      ok: false,
      message: `${name}: dist-native holds no ${name} API origin. Rebuild with: ${rebuild}\n`,
    };
  }
  return { ok: true };
}

function main() {
  const flavour = process.argv[2];
  if (flavour !== 'staging' && flavour !== 'production') {
    console.error('Usage: node ./scripts/sync.mjs <staging|production>');
    process.exit(1);
  }
  const check = validateBuiltFlavour(flavour);
  if (!check.ok) {
    process.stderr.write(check.message);
    process.exit(1);
  }
  // كل منصة بتتزامن لوحدها: Capacitor بيقرا server.hostname على iOS كمان، وiOS لازم
  // يفضل على capacitor://localhost (ADR-0055 قرار 3)، فالمزامنة لازم تمرّ من هنا.
  for (const platform of ['android', 'ios']) {
    const result = spawnSync('npx', ['cap', 'sync', platform], {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      env: { ...process.env, FLAVOUR: flavour, CAP_PLATFORM: platform },
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

const entryPath = process.argv[1];
const isMain =
  import.meta.main ??
  (entryPath !== undefined &&
    existsSync(entryPath) &&
    realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryPath));
if (isMain) {
  main();
}
