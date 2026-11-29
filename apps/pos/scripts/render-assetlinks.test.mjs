// فحوص الـrenderer بتاع مستندات ارتباط التطبيق (#1398، O-6) — بتشتغل مع `vitest`.
// الفحوص بتغطي الحالة اللي تهم على الـPOS host: بصمة معتمدة بتنشر المستند، وإعداد فاضي
// ما بينشرش حاجة (وده اللي بيخلّي الـhost يرد 404)، ووثبات الإعداد بينسخ التطبيق الصح.
// الـfixtures كلها اصطناعية: مفيش بصمة معتمدة ولا شهادة حقيقية بتدخل هنا.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  EXPECTED_PACKAGE_NAMES,
  AssetlinksConfigError,
  normalizeFingerprint,
  readConfig,
  renderAll,
} from './render-assetlinks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const FINGERPRINT =
  'AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99';

/** مجلد إعداد فيه النسختين، والاتنين من غير بصمة معتمدة. */
function configDir(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'assetlinks-config-'));
  writeFileSync(
    join(dir, 'staging.json'),
    JSON.stringify({
      packageName: 'systems.pospay.business.staging',
      bundleId: 'systems.pospay.business.staging',
      sha256CertFingerprints: [],
      appleTeamId: '',
      applePaths: ['/personal', '/personal/*'],
      ...overrides.staging,
    }),
  );
  writeFileSync(
    join(dir, 'production.json'),
    JSON.stringify({
      packageName: 'systems.pospay.business',
      bundleId: 'systems.pospay.business',
      sha256CertFingerprints: [],
      appleTeamId: '',
      applePaths: ['/personal', '/personal/*'],
      ...overrides.production,
    }),
  );
  return dir;
}

/** مجلد ناتج مؤقت، بيتشال في الآخر. */
function outputDir() {
  return mkdtempSync(join(tmpdir(), 'assetlinks-out-'));
}

describe('the app-association documents on the POS host', () => {
  test('an empty config publishes no document, so the host answers 404', () => {
    const dir = configDir();
    const out = outputDir();
    try {
      expect(renderAll(dir, out)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('an approved fingerprint publishes the document the Android verifier reads', () => {
    const dir = configDir({ staging: { sha256CertFingerprints: [FINGERPRINT] } });
    const out = outputDir();
    try {
      expect(renderAll(dir, out)).toEqual(['.well-known/assetlinks.staging.json']);
      const document = JSON.parse(
        readFileSync(join(out, '.well-known', 'assetlinks.staging.json'), 'utf8'),
      );
      expect(document).toEqual([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: {
            namespace: 'android_app',
            package_name: 'systems.pospay.business.staging',
            sha256_cert_fingerprints: [FINGERPRINT],
          },
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('the plain hex form and the colon form are the same fingerprint', () => {
    expect(normalizeFingerprint(FINGERPRINT.replaceAll(':', ''))).toBe(FINGERPRINT);
    expect(normalizeFingerprint(FINGERPRINT.toLowerCase())).toBe(FINGERPRINT);
  });

  test('the production flavour stays empty until Play App Signing', () => {
    const dir = configDir({ staging: { sha256CertFingerprints: [FINGERPRINT] } });
    const out = outputDir();
    try {
      renderAll(dir, out);
      expect(() =>
        readFileSync(join(out, '.well-known', 'assetlinks.production.json'), 'utf8'),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('the Apple document appears only with a Team ID, and its paths stay on /personal', () => {
    const dir = configDir({ staging: { appleTeamId: 'ABCDE12345' } });
    const out = outputDir();
    try {
      expect(renderAll(dir, out)).toEqual(['.well-known/apple-app-site-association.staging.json']);
      const document = JSON.parse(
        readFileSync(join(out, '.well-known', 'apple-app-site-association.staging.json'), 'utf8'),
      );
      expect(document.applinks.details[0].appIDs).toEqual([
        'ABCDE12345.systems.pospay.business.staging',
      ]);
      // الشكل الحديث: `appIDs` مع `components`. الشكل القديم (`appID` + `paths`) مالوش
      // مكان جنب `appIDs`، فالمزيج بين الاتنين مستند مش صحيح.
      expect(document.applinks.details[0].components).toEqual([
        { '/': '/personal' },
        { '/': '/personal/*' },
      ]);
      expect(document.applinks.details[0].paths).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('a flavour field inside the config cannot redirect the published document', () => {
    const dir = configDir({
      staging: { flavour: 'production', sha256CertFingerprints: [FINGERPRINT] },
    });
    const out = outputDir();
    try {
      expect(readConfig(dir, 'staging').flavour).toBe('staging');
      expect(renderAll(dir, out)).toEqual(['.well-known/assetlinks.staging.json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('a document that is no longer approved stops being served', () => {
    const dir = configDir({ staging: { sha256CertFingerprints: [FINGERPRINT] } });
    const out = outputDir();
    try {
      renderAll(dir, out);
      writeFileSync(
        join(dir, 'staging.json'),
        JSON.stringify({
          packageName: 'systems.pospay.business.staging',
          bundleId: 'systems.pospay.business.staging',
          sha256CertFingerprints: [],
          appleTeamId: '',
          applePaths: ['/personal', '/personal/*'],
        }),
      );
      renderAll(dir, out);
      expect(() =>
        readFileSync(join(out, '.well-known', 'assetlinks.staging.json'), 'utf8'),
      ).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });

  test('a config that names another application is refused', () => {
    const dir = configDir({ staging: { packageName: 'systems.pospay.business' } });
    try {
      expect(() => readConfig(dir, 'staging')).toThrow(AssetlinksConfigError);
      expect(() => readConfig(dir, 'staging')).toThrow(/packageName/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a malformed fingerprint, a repeated one and a malformed Team ID are refused', () => {
    const malformed = configDir({ staging: { sha256CertFingerprints: ['not-a-fingerprint'] } });
    const repeated = configDir({ staging: { sha256CertFingerprints: [FINGERPRINT, FINGERPRINT] } });
    const team = configDir({ staging: { appleTeamId: 'too-short' } });
    try {
      expect(() => readConfig(malformed, 'staging')).toThrow(/fingerprint/);
      expect(() => readConfig(repeated, 'staging')).toThrow(/repeats/);
      expect(() => readConfig(team, 'staging')).toThrow(/Team ID/);
    } finally {
      for (const dir of [malformed, repeated, team]) rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the application id stays the same across the shell and the configs', () => {
  test('the renderer, the Capacitor config, the Gradle flavours and the committed configs agree', () => {
    const capacitor = readFileSync(join(REPO_ROOT, 'apps/business/capacitor.config.ts'), 'utf8');
    const fromCapacitor = capacitor.match(
      /appId:\s*flavour === 'production' \? '([^']+)' : '([^']+)'/,
    );
    expect(fromCapacitor?.[1]).toBe(EXPECTED_PACKAGE_NAMES.production);
    expect(fromCapacitor?.[2]).toBe(EXPECTED_PACKAGE_NAMES.staging);

    const gradle = readFileSync(join(REPO_ROOT, 'apps/business/android/app/build.gradle'), 'utf8');
    expect(gradle.match(/staging\s*\{\s*applicationId '([^']+)'/)?.[1]).toBe(
      EXPECTED_PACKAGE_NAMES.staging,
    );
    expect(gradle.match(/production\s*\{\s*applicationId '([^']+)'/)?.[1]).toBe(
      EXPECTED_PACKAGE_NAMES.production,
    );

    const committed = join(REPO_ROOT, 'apps/pos/assetlinks');
    expect(readConfig(committed, 'staging').packageName).toBe(EXPECTED_PACKAGE_NAMES.staging);
    expect(readConfig(committed, 'production').packageName).toBe(EXPECTED_PACKAGE_NAMES.production);
  });

  test('the committed configs hold the approved staging fingerprint and no production one', () => {
    const committed = join(REPO_ROOT, 'apps/pos/assetlinks');
    const staging = readConfig(committed, 'staging');
    const production = readConfig(committed, 'production');
    // البصمة المعتمدة على staging، وبس: البصمة دي بتتوقّع نسخة واحدة، والـhost بيقدّمها
    // على الـhost بتاع staging. Production فاضية لحد ما Play App Signing يتعتمد.
    expect(staging.fingerprints).toHaveLength(1);
    expect(production.fingerprints).toEqual([]);
    // مستند Apple لسه غايب: مفيش Team ID (APP-Q3)، فالـhost بيرد 404 عليه.
    expect(staging.appleTeamId).toBe('');
    expect(production.appleTeamId).toBe('');
  });
});
