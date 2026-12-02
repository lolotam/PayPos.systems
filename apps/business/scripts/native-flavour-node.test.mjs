// اختيار Node.js في build phase بتاع Xcode (#1409): النسخة المدعومة بس (24 أو أحدث)،
// و`NODE_BINARY` لازم يكون مسار مطلق، والمسارات المعروفة بتتجرب بالترتيب — على شجرة وهمية.
// التشغيل: node --test apps/business/scripts/native-flavour-node.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const STAGING_ID = 'systems.pospay.business.staging';

function scriptPath(relative) {
  return fileURLToPath(new URL(relative, import.meta.url));
}

/** نص الـ build phase بتاع Xcode كما هو مكتوب في ملف المشروع. */
function iosFlavourPhaseScript() {
  const pbxproj = readFileSync(scriptPath('../ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  const match = /shellScript = "((?:[^"\\]|\\.)*)";/.exec(pbxproj);
  assert.ok(match !== null, 'the Xcode project holds no shell script');
  return match[1].replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"');
}

describe('the Xcode phase picks a supported Node.js (#1409)', () => {
  const posixOnly = {
    skip: process.platform === 'win32' ? 'the phase runs in a POSIX shell' : false,
  };

  /** شجرة وهمية + مجلد bin فيه node مزيف (قديم أو مدعوم) + HOME فاضي. */
  // المسارات المعروفة المطلقة بره سيطرة الاختبار: لو فيها node على الجهاز مفيش حالة «مفيش node».
  function hasSupportedSystemNode(tree) {
    const versionProbe = 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)';
    return ['/usr/local/bin/node', '/opt/homebrew/bin/node'].some(
      (path) => spawnSync(path, ['-e', versionProbe], { env: phaseEnv(tree) }).status === 0,
    );
  }

  function setup(root) {
    const srcRoot = join(root, 'ios', 'App');
    mkdirSync(join(srcRoot, 'App'), { recursive: true });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    copyFileSync(scriptPath('./native-flavour.mjs'), join(root, 'scripts', 'native-flavour.mjs'));
    writeFileSync(
      join(srcRoot, 'App', 'capacitor.config.json'),
      JSON.stringify({ appId: STAGING_ID }),
    );
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    return { srcRoot, bin, home, marker: join(root, 'ran') };
  }

  const SUPPORTED = '24.0.0';
  const UNSUPPORTED = '22.12.0';

  /**
   * node مزيف بيسجّل اسمه في ملف العلامات لما يتشغّل عليه سكريبت الفحص نفسه (مش فحص
   * النسخة `-e`)، فالاختبار بيثبت أنهي node شغّل السكريبت فعلاً، مش بس إن الـ phase نجحت.
   * فحص `-e` بتاع Xcode بيتنفّذ بنصه الحقيقي على node الحقيقي بعد ما نسخة node اتبدّلت
   * بنسخة المزيف، فالقبول والرفض بييجوا من نفس الشرط اللي في المشروع مش من exit ثابت.
   */
  function fakeNode(path, version, label) {
    const record = `case "$1" in *native-flavour.mjs) echo "${label}" >> "$FAKE_NODE_MARKER" ;; esac`;
    const probe = `if [ "$1" = "-e" ]; then exec "${process.execPath}" -e "Object.defineProperty(process.versions,'node',{value:'${version}'});$2"; fi`;
    const body = `exec "${process.execPath}" "$@"`;
    writeFileSync(path, ['#!/bin/sh', record, probe, body, ''].join('\n'), { mode: 0o755 });
  }

  /** shim بيدوّر على هدفه في الـ PATH بتاع الـ phase (مش بمسار مطلق)، زي node بتاع الـ version managers. */
  function shimNode(path, target) {
    writeFileSync(path, ['#!/bin/sh', `exec ${target} "$@"`, ''].join('\n'), { mode: 0o755 });
  }

  /** أسماء الـ node اللي شغّلت السكريبت، بالترتيب. */
  function whoRan({ marker }) {
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];
  }

  function phaseEnv({ srcRoot, bin, home, marker }) {
    return {
      PATH: bin,
      HOME: home,
      FAKE_NODE_MARKER: marker,
      SRCROOT: srcRoot,
      PRODUCT_BUNDLE_IDENTIFIER: STAGING_ID,
    };
  }

  function runPhase(tree, extraEnv = {}) {
    return spawnSync('/bin/sh', ['-c', iosFlavourPhaseScript()], {
      encoding: 'utf8',
      env: { ...phaseEnv(tree), ...extraEnv },
    });
  }

  it('skips an unsupported node on the PATH and uses a supported known location', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), UNSUPPORTED, 'path-unsupported');
      fakeNode(join(tree.home, '.local', 'bin', 'node'), SUPPORTED, 'home-local-bin');
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      // الـ node اللي على الـ PATH قديم وما شغّلش السكريبت أبداً. والمكان المعروف بيشغّله إلا
      // لو فيه node حقيقي على /usr/local/bin أو /opt/homebrew/bin (بيتجرب قبله وبره سيطرتنا).
      assert.deepEqual(whoRan(tree), hasSupportedSystemNode(tree) ? [] : ['home-local-bin']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs the script with the node on the PATH when that one is supported', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), SUPPORTED, 'path');
      fakeNode(join(tree.home, '.local', 'bin', 'node'), SUPPORTED, 'home-local-bin');
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(whoRan(tree), ['path']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs the script with an absolute NODE_BINARY ahead of the PATH', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), SUPPORTED, 'path');
      const chosen = join(tree.home, 'chosen-node');
      fakeNode(chosen, SUPPORTED, 'node-binary');
      const result = runPhase(tree, { NODE_BINARY: chosen });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(whoRan(tree), ['node-binary']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('follows a PATH shim to the supported node it resolves on the fixture PATH', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node-target'), SUPPORTED, 'shim-target');
      shimNode(join(tree.bin, 'node'), 'node-target');
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(whoRan(tree), ['shim-target']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects a PATH shim whose target is not a supported node', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node-target'), UNSUPPORTED, 'shim-target');
      shimNode(join(tree.bin, 'node'), 'node-target');
      fakeNode(join(tree.home, '.local', 'bin', 'node'), SUPPORTED, 'home-local-bin');
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(whoRan(tree), hasSupportedSystemNode(tree) ? [] : ['home-local-bin']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses when no supported node exists anywhere', posixOnly, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), UNSUPPORTED, 'path-unsupported');
      if (hasSupportedSystemNode(tree)) {
        t.skip('a supported system node exists on this machine');
        return;
      }
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.deepEqual(whoRan(tree), []);
      assert.match(result.stderr, /node is required to check the synced flavour \(Node\.js 24/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a relative NODE_BINARY instead of resolving it', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), SUPPORTED, 'path');
      const result = runPhase(tree, { NODE_BINARY: 'bin/node' });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.deepEqual(whoRan(tree), []);
      assert.match(result.stderr, /NODE_BINARY must be an absolute path/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses an absolute NODE_BINARY that is not a supported node', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), SUPPORTED, 'path');
      const old = join(tree.home, 'old-node');
      fakeNode(old, UNSUPPORTED, 'old');
      const result = runPhase(tree, { NODE_BINARY: old });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.deepEqual(whoRan(tree), []);
      assert.match(result.stderr, /NODE_BINARY points at .*not an executable Node\.js 24/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
