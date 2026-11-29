// فحص بوابة بصمة التوقيع (#1398، O-6) — `node --test`. بتشتغل على إعدادات مؤقتة بقيم وصفية
// مش حقيقية، وبتثبت إن البوابة بتتبع نفس schema الـrenderer ومبتقبلش غير مصفوفة صالحة.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGate } from './staging-fingerprint-gate.mjs';

const PACKAGE = 'systems.pospay.business.staging';
const SAMPLE = Array.from({ length: 32 }, (_, index) => (index + 16).toString(16).padStart(2, '0'))
  .join('')
  .toUpperCase();
const OTHER = SAMPLE.split('').reverse().join('');
const withColons = (hex) => hex.match(/.{2}/g).join(':');

/** يكتب إعداد staging مؤقت (وfile production فاضي) ويشغّل البوابة عليه. */
function gate(fingerprints, args) {
  const dir = mkdtempSync(join(tmpdir(), 'staging-gate-'));
  try {
    const base = { bundleId: PACKAGE, appleTeamId: '', applePaths: ['/personal'] };
    writeFileSync(
      join(dir, 'staging.json'),
      JSON.stringify({ ...base, packageName: PACKAGE, sha256CertFingerprints: fingerprints }),
    );
    return runGate(args, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('an empty approved list refuses before any secret is opened', () => {
  assert.equal(gate([], ['require']).code, 1);
});

test('a valid list passes, in either colon style', () => {
  assert.equal(gate([withColons(SAMPLE)], ['require']).code, 0);
  assert.equal(gate([SAMPLE.toLowerCase()], ['require']).code, 0);
});

test('a malformed config is refused by the renderer schema', () => {
  assert.equal(gate('not-a-list', ['require']).code, 1);
  assert.equal(gate(['abc'], ['require']).code, 1);
  assert.equal(gate([SAMPLE, withColons(SAMPLE)], ['require']).code, 1);
});

test('contains accepts only an approved fingerprint, in any common spelling', () => {
  const approved = [withColons(SAMPLE)];
  assert.equal(gate(approved, ['contains', SAMPLE]).code, 0);
  assert.equal(gate(approved, ['contains', SAMPLE.toLowerCase()]).code, 0);
  assert.equal(gate(approved, ['contains', OTHER]).code, 1);
  assert.equal(gate(approved, ['contains', '']).code, 1);
  assert.equal(gate(approved, ['contains', 'zz']).code, 1);
});

test('an unknown command is a usage error', () => {
  assert.equal(gate([SAMPLE], ['sign']).code, 2);
});
