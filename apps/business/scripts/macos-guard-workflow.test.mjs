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
      '    runs-on: [ubuntu-latest, macos]',
      '  safe:',
      '    runs-on: [ubuntu-latest, ubuntu-24.04]',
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
      '      ubuntu-latest,',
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

describe('the third correction of the workflow scanner (#1395)', () => {
  const scan = (...lines) => findUnguardedMacosWorkflowLines('other.yml', lines.join('\n'));
  const lineNumbers = (findings) => findings.map((f) => f.lineNumber);

  it('reads the runner value from the indentation, not from the trailing spaces', () => {
    assert.deepEqual(lineNumbers(scan('jobs:', '  build:', '    runs-on: macos-latest     ')), [3]);
    assert.deepEqual(
      lineNumbers(scan('jobs:', '  build:', '    runs-on: macos-latest     # runner')),
      [3],
    );
    assert.deepEqual(lineNumbers(scan('jobs:', '  build:', '    runs-on: macos-latest   ')), [3]);
  });

  it('keeps reading an indented runner list across blank and comment-only lines', () => {
    const findings = scan(
      'jobs:',
      '  build:',
      '    runs-on:',
      '      - ubuntu-latest',
      '',
      '      # the macOS label comes next',
      '      - macos',
    );
    assert.deepEqual(lineNumbers(findings), [3]);
  });

  it('keeps reading an aligned runner list across blank and comment-only lines', () => {
    const findings = scan(
      'jobs:',
      '  build:',
      '    runs-on:',
      '    - ubuntu-latest',
      '    # comment',
      '',
      '    - macos-latest',
      '    steps:',
      '    - run: echo ok',
    );
    assert.deepEqual(lineNumbers(findings), [3]);
  });

  it('inspects an inline jobs mapping instead of ignoring it', () => {
    assert.ok(scan('jobs: { build: { runs-on: macos-latest, steps: [] } }').length > 0);
    assert.ok(scan('jobs: { call: { uses: org/repo/.github/workflows/x.yml@main } }').length > 0);
    assert.ok(scan('jobs: *shared').length > 0);
    assert.ok(scan('jobs: !!map {}').length > 0);
  });

  it('refuses a workflow that has no jobs key it can read', () => {
    assert.ok(scan('name: CI', 'on: push').length > 0);
    assert.ok(scan('  jobs:', '    build:', '      runs-on: macos-latest').length > 0);
    assert.ok(scan('{ jobs: { build: { runs-on: macos-latest } } }').length > 0);
    assert.ok(scan('jobs:').length > 0);
    assert.ok(scan('jobs:', '  build:').length > 0);
    assert.ok(scan('jobs:', 'jobs:', '  a: { runs-on: ubuntu-24.04 }').length > 0);
  });

  it('refuses a quoted key or label that needs YAML escape decoding', () => {
    assert.ok(scan('"jo\\u0062s":', '  build:', '    runs-on: macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    "run\\u0073-on": macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: "macos\\x2dlatest"').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: ["mac\\u006fs"] }').length > 0);
    assert.ok(scan('jobs:', '  build: { "run\\u0073-on": macos-latest }').length > 0);
    assert.ok(scan('jobs:', '  "bu\\u0069ld": { runs-on: macos-latest }').length > 0);
  });

  it('decodes the quoted keys and labels it understands', () => {
    assert.deepEqual(
      scan(
        'jobs:',
        "  'build':",
        '    "runs-on": "ubuntu-24.04" # the runner',
        '  second: { runs-on: [\'ubuntu-latest\', "windows-latest"] }',
      ),
      [],
    );
    assert.deepEqual(lineNumbers(scan('jobs:', '  build:', "    runs-on: 'macos-latest'")), [3]);
  });

  it('refuses a key or value that starts with an anchor, alias or tag', () => {
    assert.ok(scan('jobs:', '  build:', '    &a runs-on: macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: &r macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: !!str macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: *runner').length > 0);
    assert.ok(scan('jobs:', '  build:', '    <<: *defaults').length > 0);
    assert.ok(scan('jobs:', '  build: *alias').length > 0);
    assert.ok(scan('jobs:', '  *alias : x').length > 0);
  });

  it('refuses a runner list element that is not a plain label', () => {
    assert.ok(scan('jobs:', '  build: { runs-on: [[macos]] }').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: [{ os: macos }] }').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: }').length > 0);
  });

  it('refuses a block list item written as a block scalar or a nested value', () => {
    assert.ok(
      scan('jobs:', '  build:', '    runs-on:', '      - |-', '          macos-latest').length > 0,
    );
    assert.ok(
      scan('jobs:', '  build:', '    runs-on:', '      -', '        macos-latest').length > 0,
    );
    assert.ok(
      scan('jobs:', '  build:', '    runs-on:', '      - group: x', '        labels: macos')
        .length > 0,
    );
  });

  it('refuses a job, a job key or a runner label it does not understand', () => {
    assert.ok(scan('jobs:', '  - build:', '      runs-on: ubuntu-24.04').length > 0);
    assert.ok(scan('jobs:', '  build:', '    ? runs-on', '    : macos-latest').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: ubuntu 24.04').length > 0);
    assert.ok(scan('jobs:', '  build:', '    runs-on: ubuntu', '      -latest').length > 0);
    assert.ok(scan('jobs:', '  build: { runs-on: ubuntu-24.04 } trailing').length > 0);
  });

  it('still passes ordinary workflows with plain runners', () => {
    const sample = [
      '---',
      'name: CI',
      'on:',
      '  push:',
      '    branches: [main]',
      'jobs:',
      '  one:',
      '    runs-on: ubuntu-24.04',
      '    steps:',
      '      - run: echo ok',
      '  two:',
      '    runs-on: windows-latest',
      '  three: { runs-on: ubuntu-latest, steps: [] }',
      '  four:',
      '    runs-on:',
      '      - ubuntu-24.04',
      '',
      '      - windows-latest',
      '    needs: [one]',
    ].join('\n');
    assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', sample), []);
  });

  describe('flow separators (#1411)', () => {
    const bad = [
      '[ubuntu-latest,, windows-latest]',
      '[, ubuntu-latest]',
      '["ubuntu-latest" "windows-latest"]',
      '[ubuntu-latest, windows-latest',
      '[[ubuntu-latest] [windows-latest]]',
    ];
    for (const value of bad) {
      it('fails closed on direct runs-on ' + value, () => {
        const sample = ['jobs:', '  a:', '    runs-on: ' + value].join('\n');
        const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
        assert.equal(findings.length, 1);
        assert.match(findings[0].reason, /cannot read/);
      });
      it('fails closed on flow-mapped job runs-on ' + value, () => {
        const sample = ['jobs:', '  a: { runs-on: ' + value + ', steps: [] }'].join('\n');
        const findings = findUnguardedMacosWorkflowLines('other.yml', sample);
        assert.equal(findings.length, 1);
        assert.match(findings[0].reason, /cannot read/);
      });
    }

    it('fails closed on a flow map missing a comma between entries', () => {
      const sample = ['jobs:', '  a: { runs-on: ubuntu-latest steps: [] }'].join('\n');
      assert.equal(findUnguardedMacosWorkflowLines('other.yml', sample).length, 1);
    });

    it('accepts well-formed lists, including a trailing comma, direct and flow-mapped', () => {
      const sample = [
        'jobs:',
        '  a:',
        '    runs-on: [ubuntu-latest, windows-latest,]',
        '  b: { runs-on: [ubuntu-24.04,], steps: [] }',
        '  c: { runs-on: [ ubuntu-latest , windows-latest ], steps: [], }',
      ].join('\n');
      assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', sample), []);
    });
  });

  describe('tab handling (#1411)', () => {
    it('accepts a tab inside literal and folded block script content', () => {
      const sample = [
        'jobs:',
        '  a:',
        '    runs-on: ubuntu-24.04',
        '    steps:',
        '      - run: |',
        '          printf a',
        '          \tindented-with-tab',
        '',
        '        \tdeeper',
        '      - run: >-',
        '          \tfolded tab',
      ].join('\n');
      assert.deepEqual(findUnguardedMacosWorkflowLines('other.yml', sample), []);
    });

    it('still rejects structural tab indentation, also right after a block scalar ends', () => {
      const structural = ['jobs:', '  a:', '\truns-on: macos-latest'].join('\n');
      assert.equal(findUnguardedMacosWorkflowLines('other.yml', structural).length, 1);
      const afterBlock = [
        'jobs:',
        '  a:',
        '    runs-on: ubuntu-24.04',
        '    steps:',
        '      - run: |',
        '          echo ok',
        '  \tb:',
        '    runs-on: macos-latest',
      ].join('\n');
      const findings = findUnguardedMacosWorkflowLines('other.yml', afterBlock);
      assert.equal(findings.length, 1);
      assert.equal(findings[0].lineNumber, 7);
      assert.match(findings[0].reason, /tab indentation/);
    });

    it('rejects a column-zero tab even right below a block scalar header', () => {
      const sample = [
        'jobs:',
        '  a:',
        '    runs-on: ubuntu-24.04',
        '    steps:',
        '      - run: |',
        '\tnot-content',
      ].join('\n');
      assert.equal(findUnguardedMacosWorkflowLines('other.yml', sample).length, 1);
    });
  });
});
