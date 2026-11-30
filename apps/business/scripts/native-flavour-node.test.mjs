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
    return { srcRoot, bin, home };
  }

  function fakeNode(path, supported) {
    const body = supported ? `exec "${process.execPath}" "$@"` : 'exit 1';
    writeFileSync(path, ['#!/bin/sh', body, ''].join('\n'), { mode: 0o755 });
  }

  function runPhase({ srcRoot, bin, home }, extraEnv = {}) {
    return spawnSync('/bin/sh', ['-c', iosFlavourPhaseScript()], {
      encoding: 'utf8',
      env: {
        PATH: bin,
        HOME: home,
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
      fakeNode(join(tree.bin, 'node'), false);
      fakeNode(join(tree.home, '.local', 'bin', 'node'), true);
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // المسارات المعروفة المطلقة بره سيطرة الاختبار: لو فيها node على الجهاز مفيش حالة «مفيش node».
  const systemNode = ['/usr/local/bin/node', '/opt/homebrew/bin/node'].some((path) =>
    existsSync(path),
  );
  const noNodeAnywhere = {
    skip:
      process.platform === 'win32' || systemNode ? 'a system node exists on this machine' : false,
  };

  it('refuses when no supported node exists anywhere', noNodeAnywhere, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), false);
      const result = runPhase(tree);
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /node is required to check the synced flavour \(Node\.js 24/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a relative NODE_BINARY instead of resolving it', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), true);
      const result = runPhase(tree, { NODE_BINARY: 'bin/node' });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /NODE_BINARY must be an absolute path/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses an absolute NODE_BINARY that is not a supported node', posixOnly, () => {
    const root = mkdtempSync(join(tmpdir(), 'pospay-native-flavour-'));
    try {
      const tree = setup(root);
      fakeNode(join(tree.bin, 'node'), true);
      const old = join(tree.home, 'old-node');
      fakeNode(old, false);
      const result = runPhase(tree, { NODE_BINARY: old });
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /NODE_BINARY points at .*not an executable Node\.js 24/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
