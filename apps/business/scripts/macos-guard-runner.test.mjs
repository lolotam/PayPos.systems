// دليل نظام تشغيل الـ runner (#1411): الفاحص بيقبل بس الأسماء المعتمدة من GitHub-hosted،
// وأي label تاني (self-hosted، أو اسم يختاره المشرف، أو runner أكبر) بيتقفل.
// التشغيل: node --test apps/business/scripts/macos-guard-runner.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findUnguardedMacosWorkflowLines } from './macos-guard-workflow.mjs';

const scan = (...lines) => findUnguardedMacosWorkflowLines('other.yml', lines.join('\n'));
const lineNumbers = (findings) => findings.map((finding) => finding.lineNumber);

describe('the runner operating system evidence (#1411)', () => {
  it('accepts the approved GitHub-hosted labels', () => {
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: ubuntu-latest'), []);
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: ubuntu-24.04'), []);
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: ubuntu-22.04'), []);
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: windows-latest'), []);
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: windows-2025'), []);
    assert.deepEqual(scan('jobs:', '  build:', '    runs-on: [ubuntu-latest]'), []);
  });

  it('refuses a macOS runner outside mobile.yml', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: macos-latest');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /macOS/);
  });

  it('refuses a dynamic runner', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: ${{ matrix.os }}');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /dynamic/);
  });

  it('refuses a self-hosted runner because the label proves no operating system', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: self-hosted');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /not a supported runner configuration/);
  });

  it('refuses a self-hosted runner that names an operating system', () => {
    // label زي `linux` بيحسمه المشرف، فمش دليل على إن الجهاز مش macOS.
    const findings = scan('jobs:', '  build:', '    runs-on: [self-hosted, linux, x64]');
    assert.deepEqual(lineNumbers(findings), [3, 3, 3]);
    assert.ok(findings.every((finding) => /not a supported runner configuration/.test(finding.reason)));
  });

  it('refuses an administrator-defined label', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: mac-builder');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /mac-builder/);
  });

  it('refuses a larger runner', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: ubuntu-latest-16-cores');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /not a supported runner configuration/);
  });

  it('refuses the unsupported label of a list that holds a supported one', () => {
    const findings = scan('jobs:', '  build:', '    runs-on: [ubuntu-latest, self-hosted]');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.equal(findings.length, 1);
    assert.match(findings[0].reason, /self-hosted/);
  });

  it('refuses an unsupported label inside a block list', () => {
    const findings = scan('jobs:', '  build:', '    runs-on:', '      - ubuntu-latest', '      - custom');
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /custom/);
  });
});
