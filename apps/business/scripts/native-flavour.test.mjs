// فحص النسخة المتزامنة من الـ native (#565): القرار (يقبل ولا يرفض) بيتفحص بمدخلات وهمية،
// وbuild phase بتاع iOS بيتنفذ فعلاً على شجرة وهمية — من غير macOS ولا حساب مدفوع.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkSyncedAppId, readSyncedAppId } from './native-flavour.mjs';
import { validateBuiltFlavour } from './sync.mjs';

const STAGING_ID = 'systems.pospay.business.staging';
const PRODUCTION_ID = 'systems.pospay.business';

function scriptPath(relative) {
  return fileURLToPath(new URL(relative, import.meta.url));
}

it('sync rejects an invalid flavour when launched through a linked directory', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'pospay-sync-entry-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const linked = join(temp, 'scripts');
  symlinkSync(scriptPath('./'), linked, process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, [join(linked, 'sync.mjs'), 'bogus'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /staging.*production/);
});

/** نص الـ build phase بتاع Xcode كما هو مكتوب في ملف المشروع. */
function iosFlavourPhaseScript() {
  const pbxproj = readFileSync(scriptPath('../ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  const match = /shellScript = "((?:[^"\\]|\\.)*)";/.exec(pbxproj);
  assert.ok(match !== null, 'the Xcode project holds no shell script');
  return match[1].replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"');
}

/** مدخلات الـ build phase كما هي معلنة في ملف المشروع. */
function iosFlavourPhaseInputs() {
  const pbxproj = readFileSync(scriptPath('../ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  const match = /inputPaths = \(([\s\S]*?)\n\s*\);/.exec(pbxproj);
  assert.ok(match !== null, 'the Xcode project declares no input paths');
  return match[1]
    .split('\n')
    .map((line) => line.trim().replace(/,$/, '').replace(/^"|"$/g, ''))
    .filter((line) => line !== '');
}

describe('the synced flavour decision (#565)', () => {
  it('accepts a synced app id that matches the native id', () => {
    assert.deepEqual(checkSyncedAppId({ syncedAppId: STAGING_ID, expectedAppId: STAGING_ID }), {
      ok: true,
    });
  });

  it('refuses a synced app id from another flavour', () => {
    const result = checkSyncedAppId({
      syncedAppId: STAGING_ID,
      expectedAppId: PRODUCTION_ID,
    });
    assert.equal(result.ok, false);
    assert.match(result.message ?? '', /does not match the native app id/);
  });

  it('refuses a synced config without an app id', () => {
    const result = checkSyncedAppId({ syncedAppId: '', expectedAppId: PRODUCTION_ID });
    assert.equal(result.ok, false);
    assert.match(result.message ?? '', /has no appId/);
  });

  it('refuses a missing or unreadable synced config', () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const missing = readSyncedAppId(join(root, 'capacitor.config.json'));
      assert.equal(missing.ok, false);
      assert.match(missing.message ?? '', /run sync:staging or sync:production first/);

      writeFileSync(join(root, 'capacitor.config.json'), '{ not json');
      const broken = readSyncedAppId(join(root, 'capacitor.config.json'));
      assert.equal(broken.ok, false);
      assert.match(broken.message ?? '', /could not be read/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the iOS build phase on a synthetic tree (#565)', () => {
  const isWindows = process.platform === 'win32';

  /**
   * الشجرة الوهمية بترسم عمق المشروع الحقيقي: `SRCROOT` عند Xcode هو المجلد اللي فيه
   * `App.xcodeproj` يعني `apps/business/ios/App`، فالسكربت المشترك على مستويين فوقه
   * (`apps/business/scripts`) وملف الإعدادات جوه `App` جواه (`ios/App/App`).
   */
  function syntheticTree(root, appId) {
    const srcRoot = join(root, 'ios', 'App');
    mkdirSync(join(srcRoot, 'App'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(scriptPath('./native-flavour.mjs'), join(root, 'scripts', 'native-flavour.mjs'));
    writeFileSync(join(srcRoot, 'App', 'capacitor.config.json'), JSON.stringify({ appId }));
    return srcRoot;
  }

  it(
    'accepts a build whose synced app id matches the bundle id',
    {
      skip: isWindows ? 'the Xcode build phase runs in a POSIX shell' : false,
    },
    () => {
      const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
      try {
        const srcRoot = syntheticTree(root, STAGING_ID);

        const result = spawnSync('sh', ['-c', iosFlavourPhaseScript()], {
          encoding: 'utf8',
          env: { ...process.env, SRCROOT: srcRoot, PRODUCT_BUNDLE_IDENTIFIER: STAGING_ID },
        });
        assert.equal(result.status, 0, result.stderr);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it(
    'refuses a build whose synced app id is another flavour',
    {
      skip: isWindows ? 'the Xcode build phase runs in a POSIX shell' : false,
    },
    () => {
      const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
      try {
        const srcRoot = syntheticTree(root, STAGING_ID);

        const result = spawnSync('sh', ['-c', iosFlavourPhaseScript()], {
          encoding: 'utf8',
          env: { ...process.env, SRCROOT: srcRoot, PRODUCT_BUNDLE_IDENTIFIER: PRODUCTION_ID },
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /does not match the native app id/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it(
    'finds node through NODE_BINARY when the PATH has none (#1409)',
    {
      skip: isWindows ? 'the Xcode build phase runs in a POSIX shell' : false,
    },
    () => {
      const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
      try {
        const srcRoot = syntheticTree(root, STAGING_ID);

        const result = spawnSync('/bin/sh', ['-c', iosFlavourPhaseScript()], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: '',
            NODE_BINARY: process.execPath,
            SRCROOT: srcRoot,
            PRODUCT_BUNDLE_IDENTIFIER: STAGING_ID,
          },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it(
    'refuses clearly when NODE_BINARY points at nothing (#1409)',
    {
      skip: isWindows ? 'the Xcode build phase runs in a POSIX shell' : false,
    },
    () => {
      const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
      try {
        const srcRoot = syntheticTree(root, STAGING_ID);

        const result = spawnSync('/bin/sh', ['-c', iosFlavourPhaseScript()], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: '',
            NODE_BINARY: join(root, 'no-node-here'),
            SRCROOT: srcRoot,
            PRODUCT_BUNDLE_IDENTIFIER: STAGING_ID,
          },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /NODE_BINARY points at/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

describe('the native build wiring (#565)', () => {
  it('runs the shared check from the Android variant and the Xcode phase', () => {
    const gradle = readFileSync(scriptPath('../android/app/build.gradle'), 'utf8');
    assert.match(gradle, /native-flavour\.mjs/);
    assert.match(gradle, /--expected/);
    assert.match(gradle, /variant\.preBuildProvider\.configure\s*\{\s*dependsOn\(checkTask\)\s*\}/);

    const phase = iosFlavourPhaseScript();
    assert.match(phase, /native-flavour\.mjs/);
    // `SRCROOT` عند Xcode هو `apps/business/ios/App` (المجلد اللي فيه `App.xcodeproj`)،
    // فالسكربت المشترك على `apps/business/scripts` محتاج مستويين فوقه.
    assert.match(phase, /\$SRCROOT\/\.\.\/\.\.\/scripts\/native-flavour\.mjs/);
    assert.match(phase, /--expected "\$\{PRODUCT_BUNDLE_IDENTIFIER\}"/);
  });

  it('declares the script and the synced config as the build phase inputs (#1409)', () => {
    // من غير المدخلات المعلنة، Xcode مش بيبقى عارف phase بيعتمد على إيه، والبناء اللي
    // محمي (user script sandboxing) مش بيقدر يقرا الملفات بره المجلد من غيرها.
    const inputs = iosFlavourPhaseInputs();
    assert.ok(inputs.includes('$(SRCROOT)/../../scripts/native-flavour.mjs'));
    assert.ok(inputs.includes('$(SRCROOT)/App/capacitor.config.json'));
  });

  it('resolves node for the GUI and the CI build paths (#1409)', () => {
    const phase = iosFlavourPhaseScript();
    // `NODE_BINARY` متى كان محدد هو المرجع، وبعده الـPATH وبعده المسارات المعروفة.
    assert.match(phase, /NODE_BINARY/);
    assert.match(phase, /command -v node/);
    assert.match(phase, /\/opt\/homebrew\/bin\/node/);
    assert.match(phase, /\.nvm\/versions\/node/);
    // ورفض واضح لما مفيش node خالص.
    assert.match(phase, /node is required to check the synced flavour/);
  });
});

describe('synced native flavour checks (#565)', () => {
  it('validates built dist-native assets per flavour via validateBuiltFlavour', () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-sync-check-'));
    try {
      const missing = validateBuiltFlavour('staging', join(root, 'missing'));
      assert.equal(missing.ok, false);
      assert.match(missing.message, /no dist-native build found/);

      writeFileSync(join(root, 'index.js'), 'const api = "https://api.staging.pospay.systems";');
      assert.deepEqual(validateBuiltFlavour('staging', root), { ok: true });
      const wrongProd = validateBuiltFlavour('production', root);
      assert.equal(wrongProd.ok, false);
      assert.match(wrongProd.message, /holds the staging build/);

      writeFileSync(join(root, 'index.js'), 'const api = "https://api.pospay.systems";');
      assert.deepEqual(validateBuiltFlavour('production', root), { ok: true });
      const wrongStage = validateBuiltFlavour('staging', root);
      assert.equal(wrongStage.ok, false);
      assert.match(wrongStage.message, /holds the production build/);

      writeFileSync(join(root, 'index.js'), 'console.log("neutral");');
      const noOrigin = validateBuiltFlavour('staging', root);
      assert.equal(noOrigin.ok, false);
      assert.match(noOrigin.message, /holds no staging API origin/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('guards both Android preBuild and iOS Xcode build phases against synced appId mismatches', () => {
    const capConfig = readFileSync(
      fileURLToPath(new URL('../capacitor.config.ts', import.meta.url)),
      'utf8',
    );
    const gradle = readFileSync(
      fileURLToPath(new URL('../android/app/build.gradle', import.meta.url)),
      'utf8',
    );
    const pbxproj = readFileSync(
      fileURLToPath(new URL('../ios/App/App.xcodeproj/project.pbxproj', import.meta.url)),
      'utf8',
    );
    assert.match(
      capConfig,
      /appId:\s*flavour === 'production' \? 'systems\.pospay\.business' : 'systems\.pospay\.business\.staging'/,
    );
    assert.match(gradle, /staging\s*\{[\s\S]*applicationId\s+'systems\.pospay\.business\.staging'/);
    assert.match(gradle, /production\s*\{[\s\S]*applicationId\s+'systems\.pospay\.business'/);
    assert.match(gradle, /SyncedFlavour/);
    assert.match(gradle, /capacitor\.config\.json/);
    assert.match(gradle, /variant\.preBuildProvider\.configure\s*\{\s*dependsOn\(checkTask\)\s*\}/);
    assert.match(pbxproj, /Check Synced Flavour/);
    assert.match(pbxproj, /native-flavour\.mjs/);
    assert.match(pbxproj, /--expected.*PRODUCT_BUNDLE_IDENTIFIER/);
    assert.match(pbxproj, /PRODUCT_BUNDLE_IDENTIFIER = systems\.pospay\.business\.staging;/);
  });
});
