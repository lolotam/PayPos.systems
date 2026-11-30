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
  const systemNode =
    process.platform !== 'win32' &&
    ['/usr/local/bin/node', '/opt/homebrew/bin/node'].some((path) => {
      const version = spawnSync(path, ['--version'], { encoding: 'utf8' });
      return version.status === 0 && Number(/^v(\d+)\./.exec(version.stdout)?.[1]) >= 24;
    });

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

  /**
   * node مزيف بيسجّل اسمه في ملف العلامات لما يتشغّل عليه سكريبت الفحص نفسه (مش فحص
   * النسخة `-e`)، فالاختبار بيثبت أنهي node شغّل السكريبت فعلاً، مش بس إن الـ phase نجحت.
   * اللي بيقبل نسخة مدعومة بيشغّل node الحقيقي، واللي مش مدعوم بيفشل في فحص النسخة.
   */
  function fakeNode(path, supported, label) {
    const record = `case "$1" in *native-flavour.mjs) echo "${label}" >> "$FAKE_NODE_MARKER" ;; esac`;
    const body = supported ? `exec "${process.execPath}" "$@"` : 'exit 1';
    writeFileSync(path, ['#!/bin/sh', record, body, ''].join('\n'), { mode: 0o755 });
  }

  /** أسماء الـ node اللي شغّلت السكريبت، بالترتيب. */
  function whoRan({ marker }) {
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];
  }

  function runPhase({ srcRoot, bin, home, marker }, extraEnv = {}) {
    return spawnSync('/bin/sh', ['-c', iosFlavourPhaseScript()], {
      encoding: 'utf8',
      env: {
        PATH: bin,
        HOME: home,
        FAKE_NODE_MARKER: marker,
        SRCROOT: srcRoot,
        PRODUCT_BUNDLE_IDENTIFIER: STAGING_ID,
        ...extraEnv,
      },
    });
  }

  it('skips an unsupported node on the PATH and uses a supported known location', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), false, 'path-unsupported');
      fakeNode(join(tree.home, '.local', 'bin', 'node'), true, 'home-local-bin');
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      // الـ node اللي على الـ PATH قديم وما شغّلش السكريبت أبداً. والمكان المعروف بيشغّله إلا
      // لو فيه node حقيقي على /usr/local/bin أو /opt/homebrew/bin (بيتجرب قبله وبره سيطرتنا).
      assert.deepEqual(whoRan(tree), systemNode ? [] : ['home-local-bin']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('runs the script with the node on the PATH when that one is supported', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), true, 'path');
      fakeNode(join(tree.home, '.local', 'bin', 'node'), true, 'home-local-bin');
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
      fakeNode(join(tree.bin, 'node'), true, 'path');
      const chosen = join(tree.home, 'chosen-node');
      fakeNode(chosen, true, 'node-binary');
      const result = runPhase(tree, { NODE_BINARY: chosen });
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(whoRan(tree), ['node-binary']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  const noNodeAnywhere = {
    skip:
      process.platform === 'win32' || systemNode ? 'a system node exists on this machine' : false,
  };

  it('refuses when no supported node exists anywhere', noNodeAnywhere, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), false, 'path-unsupported');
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
      fakeNode(join(tree.bin, 'node'), true, 'path');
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
      fakeNode(join(tree.bin, 'node'), true, 'path');
      const old = join(tree.home, 'old-node');
      fakeNode(old, false, 'old');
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
