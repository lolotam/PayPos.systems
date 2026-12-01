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
    assert.ok(
      findings.every((finding) => /not a supported runner configuration/.test(finding.reason)),
    );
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
    const findings = scan(
      'jobs:',
      '  build:',
      '    runs-on:',
      '      - ubuntu-latest',
      '      - custom',
    );
    assert.deepEqual(lineNumbers(findings), [3]);
    assert.match(findings[0].reason, /custom/);
  });
});

describe('defensive corrections of the workflow scanner (#1411)', () => {
  const job = (...body) => scan('jobs:', '  build:', ...body.map((line) => '    ' + line));

  it('refuses schema keys written with nonstandard casing', () => {
    assert.ok(scan('Jobs:', '  build:', '    runs-on: macos-latest').length > 0);
    assert.ok(job('Runs-On: macos-latest').length > 0);
    assert.ok(job('RUNS-ON: ubuntu-latest').length > 0);
    assert.ok(
      job('runs-on: ubuntu-latest', 'Uses: org/repo/.github/workflows/x.yml@main').length > 0,
    );
    assert.ok(scan('jobs:', '  build: { Runs-On: macos-latest }').length > 0);
    assert.ok(
      scan('jobs:', '  build: { runs-on: ubuntu-latest, USES: org/r/.github/workflows/x.yml@m }')
        .length > 0,
    );
  });

  it('refuses line separators other than LF and CRLF, and tab indentation', () => {
    const base = 'jobs:@  build:@    runs-on: ubuntu-latest';
    for (const separator of ['\r', '\u0085', '\u2028', '\u2029']) {
      const findings = findUnguardedMacosWorkflowLines(
        'other.yml',
        base.replaceAll('@', separator),
      );
      assert.ok(findings.length > 0, 'separator ' + JSON.stringify(separator));
    }
    assert.ok(scan('jobs:', '  build:', '\truns-on: ubuntu-latest').length > 0);
  });

  it('keeps accepting LF and CRLF files', () => {
    const lines = ['jobs:', '  build:', '    runs-on: ubuntu-latest'];
    assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', lines.join('\n')), []);
    assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', lines.join('\r\n')), []);
  });

  it('refuses empty and unsupported selectors', () => {
    assert.ok(job('runs-on: []').length > 0);
    assert.ok(job('runs-on: ""').length > 0);
    assert.ok(job("runs-on: ''").length > 0);
    assert.ok(job('runs-on: [ubuntu-latest, , windows-latest]').length > 0);
    assert.ok(job('runs-on: [, ubuntu-latest]').length > 0);
    assert.ok(job('runs-on: ~').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: [] }').length > 0);
  });

  it('refuses nested arrays in flow and block form', () => {
    assert.ok(job('runs-on: [[ubuntu-latest]]').length > 0);
    assert.ok(job('runs-on: [ubuntu-latest, [windows-latest]]').length > 0);
    assert.ok(job('runs-on:', '  - - ubuntu-latest').length > 0);
    assert.ok(job('runs-on:', '  - [ubuntu-latest]').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: [[ubuntu-latest]] }').length > 0);
  });

  it('refuses every block scalar form because chomping and folding change the value', () => {
    for (const indicator of ['|', '>', '|-', '>-', '|+', '>+', '|2']) {
      const findings = job('runs-on: ' + indicator, '  ubuntu-latest', 'steps: []');
      assert.equal(findings.length, 1, 'indicator ' + indicator);
      assert.equal(findings[0].lineNumber, 3);
    }
  });

  it('refuses a job with no runner selector and a duplicated one', () => {
    assert.ok(job('steps: []').length > 0);
    assert.ok(job('name: build', 'needs: [other]').length > 0);
    assert.ok(scan('jobs:', '  build: { steps: [] }').length > 0);
    assert.ok(job('runs-on: ubuntu-latest', 'runs-on: macos-latest').length > 0);
    assert.ok(
      scan('jobs:', '  build: { runs-on: ubuntu-latest, runs-on: ubuntu-24.04 }').length > 0,
    );
  });

  it('still accepts ordinary hosted jobs', () => {
    assert.deepEqual(job('runs-on: ubuntu-latest', 'steps:', '  - run: echo ok'), []);
    assert.deepEqual(job('runs-on: [windows-latest, windows-2025]'), []);
    assert.deepEqual(job('runs-on:', '  - ubuntu-24.04'), []);
    assert.deepEqual(scan('jobs:', '  build: { runs-on: ubuntu-latest, steps: [] }'), []);
  });
});
