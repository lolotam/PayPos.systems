// فاحص ملفات الـ workflows (#615): اختيار الـ runner ونداء الـ reusable workflow بس.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findUnguardedMacosWorkflowLines } from './macos-guard-workflow.mjs';

describe('workflow macOS and reusable-workflow guard (#615)', () => {
  it('flags a macOS runner selector, a dynamic runner and a job-level reusable call', () => {
    const sample = [
      'jobs:',
      '  matrix-job:',
      '    strategy:',
      '      matrix:',
      '        os: [ubuntu-latest, MacOS-15]',
      '    runs-on: ${{ matrix.os }}',
      '  reusable:',
      '    uses: org/repo/.github/workflows/ios.yml@main',
      '  safe-step:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - uses: actions/checkout@v7',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [6, 8],
    );
  });

  it('flags a flow-mapped job whose runner is dynamic or macOS', () => {
    const sample = [
      'jobs:',
      '  build: { runs-on: "${{ vars.RUNNER }}", steps: [] }',
      '  mac: { runs-on: macos-latest }',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [2, 3],
    );
  });

  it('does not flag a macOS word in a step name, a command or an artifact name', () => {
    const sample = [
      'jobs:',
      '  ubuntu:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - name: publish the macos notes',
      '      - run: echo "the macos build is documented"',
      '      - uses: actions/upload-artifact@v7',
      '        with:',
      '          name: macos-simulator-log',
    ].join('\n');

    assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', sample), []);
  });

  it('passes on the repository ci.yml without flagging step-level uses or comments', () => {
    const ciPath = fileURLToPath(new URL('../../../.github/workflows/ci.yml', import.meta.url));
    const findings = findUnguardedMacosWorkflowLines('ci.yml', readFileSync(ciPath, 'utf8'));
    assert.deepEqual(findings, []);
  });

  it('flags multiline runs-on and flow-mapped reusable uses while keeping aligned step dashes safe', () => {
    const multilineSample = [
      'jobs:',
      '  block-runs:',
      '    runs-on: |-',
      '      ${{ matrix.os }}',
      '  quoted-runs:',
      '    runs-on: "',
      '      ${{ inputs.os }}"',
      '  reusable: { uses: org/repo/.github/workflows/ios.yml@main }',
    ].join('\n');
    const multilineFindings = findUnguardedMacosWorkflowLines('other.yml', multilineSample);
    assert.equal(multilineFindings.length, 3);
    // الملاحظة بتقف عند سطر `runs-on` نفسه: هو السطر اللي فيه اختيار الـ runner.
    assert.deepEqual(
      multilineFindings.map((f) => f.lineNumber),
      [3, 6, 8],
    );

    const alignedStepsSample = [
      'jobs:',
      '  safe:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '    - uses: actions/checkout@v7',
      '    - run: echo ok',
      '  next:',
      '    uses: org/repo/.github/workflows/ios.yml@main',
    ].join('\n');
    const alignedFindings = findUnguardedMacosWorkflowLines('other.yml', alignedStepsSample);
    assert.equal(alignedFindings.length, 1);
    assert.equal(alignedFindings[0].lineNumber, 8);
  });

  it('flags a macOS label after a comma in a flow runner list (#1395)', () => {
    const sample = [
      'jobs:',
      '  build:',
      '    runs-on: [self-hosted, macos]',
      '  safe:',
      '    runs-on: [self-hosted, ubuntu-24.04]',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [3],
    );
  });

  it('flags a macOS label in a runner list without indentation (#1395)', () => {
    const sample = [
      'jobs:',
      '  build:',
      '    runs-on:',
      '    - ubuntu-24.04',
      '    - macos-latest',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [3],
    );
  });

  it('flags a macOS label in a runner list that spans several lines (#1395)', () => {
    const sample = [
      'jobs:',
      '  build:',
      '    runs-on: [',
      '      self-hosted,',
      '      macos-latest',
      '    ]',
    ].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [3],
    );
  });

  it('refuses a runner selector written as a mapping (#1395)', () => {
    const sample = ['jobs:', '  build:', '    runs-on:', '      os: macos-latest'].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.equal(findings.length, 1);
    assert.match(findings[0].reason, /cannot read/);
  });

  it('refuses a runner selector with a nested list (#1395)', () => {
    const sample = ['jobs:', '  build:', '    runs-on: [[self-hosted], macos]'].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.equal(findings.length, 1);
    assert.match(findings[0].reason, /cannot read/);
  });

  it('flags a quoted runner key the same as a plain one', () => {
    const sample = ['jobs:', '  build:', '    "runs-on": macos-latest'].join('\n');

    const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
    assert.deepEqual(
      findings.map((f) => f.lineNumber),
      [3],
    );
  });

  it('does not read a runner selector written inside a shell block (#1395)', () => {
    const sample = [
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - run: |',
      '          echo "runs-on: macos-latest"',
      '          echo "runs-on: [self-hosted, macos]"',
    ].join('\n');

    assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', sample), []);
  });
});
