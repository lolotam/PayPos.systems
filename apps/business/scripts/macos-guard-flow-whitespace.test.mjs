// الدفعة الثالثة من تصحيحات فاحص الـ workflows (#1411): محتوى block scalar وTab، وحدود
// المفتاح والقيمة في flow، وتركيبات الـ labels المختلطة. كل الملفات هنا مصطنعة ومحلية.
// التشغيل: node --test apps/business/scripts/macos-guard-flow-whitespace.test.mjs
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { findUnguardedMacosWorkflowLines } from './macos-guard-workflow.mjs';

const scan = (...lines) => findUnguardedMacosWorkflowLines('other.yml', lines.join('\n'));
const stepsJob = (...stepLines) => [
  'jobs:',
  '  a:',
  '    runs-on: ubuntu-24.04',
  '    steps:',
  ...stepLines,
];

describe('block scalar tab content (#1411)', () => {
  it('accepts a tab after the explicit indentation indicator and rejects one before it', () => {
    assert.deepEqual(scan(...stepsJob('      - run: |2', '          \tok', '          plain')), []);
    const shallow = scan(...stepsJob('      - run: |2', '          first', '        \tbad'));
    assert.equal(shallow.length, 1);
    assert.match(shallow[0].reason, /tab indentation/);
    assert.equal(shallow[0].lineNumber, 7);
  });

  it('honors the inferred first content indentation, not just any deeper line', () => {
    assert.deepEqual(
      scan(...stepsJob('      - run: |', '            deep', '            \tok')),
      [],
    );
    const shallow = scan(...stepsJob('      - run: |', '            deep', '          \tbad'));
    assert.equal(shallow.length, 1);
    assert.match(shallow[0].reason, /tab indentation/);
  });

  it('recognizes anchored, tagged, chomped and keyless block scalar headers', () => {
    for (const header of [
      '      - run: &script |',
      '      - run: !!str >-',
      '      - run: &s |+2',
      '      - run: |2-',
      '      - |',
    ]) {
      const body = header.endsWith('- |') ? '        ' : '          ';
      assert.deepEqual(scan(...stepsJob(header, body + '\tok')), [], header);
    }
  });

  it('does not treat a plain value that ends in a pipe or arrow as a block header', () => {
    for (const plain of ['      - run: echo - |', '      - run: echo >', '        name: a: |x']) {
      const findings = scan(...stepsJob(plain, '          \tnot-script'));
      assert.equal(findings.length, 1, plain);
      assert.match(findings[0].reason, /tab indentation/);
    }
  });

  it('keeps rejecting a tab on the first line when it sits at structural indentation', () => {
    const findings = scan(...stepsJob('      - run: |', '    \tnot-content'));
    assert.equal(findings.length, 1);
    assert.match(findings[0].reason, /tab indentation/);
  });
});

describe('block scalar headers with tab separators and standalone headers (#1434)', () => {
  it('accepts script tabs after a tab-separated header', () => {
    for (const header of [
      '      - run:	|',
      '      - run: 	|',
      '      - run:	&script	|',
      '      - run: &script	!!str	>-',
      '      - run:	|2  # note',
    ]) {
      assert.deepEqual(scan(...stepsJob(header, '          	ok')), [], JSON.stringify(header));
    }
  });

  it('accepts script tabs under a header on its own indented line', () => {
    assert.deepEqual(scan(...stepsJob('      - run:', '          |', '            	ok')), []);
    assert.deepEqual(scan(...stepsJob('      - run:', '          >-', '            	ok')), []);
    assert.deepEqual(scan(...stepsJob('      - run:', '          |2', '            	ok')), []);
    assert.deepEqual(scan(...stepsJob('      -', '        |', '          	ok')), []);
    assert.deepEqual(
      scan(...stepsJob('      - run:', '          # note', '          |', '            	ok')),
      [],
    );
  });

  it('accepts scalar separators after a dash and properties on the owner line', () => {
    for (const header of [
      ['      -\t|'],
      ['      - run: &script', '          |'],
      ['      - run: !!str', '          >-'],
      ['      - run: !', '          |'],
      ['      - &script', '        |2'],
      ['      - !', '        |'],
    ]) {
      assert.deepEqual(scan(...stepsJob(...header, '            \tok')), [], header.join('\n'));
    }
    assert.deepEqual(
      scan('jobs:', '  a:', '    runs-on: ubuntu-latest', '    needs:', '    -\t|-', '      \tok'),
      [],
    );
  });

  it('keeps structural tab validation around a standalone header', () => {
    const cases = [
      // السطر السابق مش مفتاح فاضي: الرأس اللي لوحده مش صاحبه.
      stepsJob('      - run: echo hi', '          |', '            	bad'),
      // الرأس على نفس مسافة المفتاح مش أعمق منه.
      stepsJob('      - run:', '        |', '            	bad'),
      // tab على مسافة بنيوية قبل المحتوى.
      stepsJob('      - run:', '          |', '    	bad'),
      // tab بعد انتهاء الـscalar.
      stepsJob('      - run:', '          |', '            ok', '      	- run: echo'),
      // tab في المسافة البادئة للرأس نفسه.
      stepsJob('      - run:', '	|', '            ok'),
    ];
    for (const lines of cases) {
      const findings = scan(...lines);
      assert.equal(findings.length, 1, lines.join('|'));
      assert.match(findings[0].reason, /tab indentation/);
    }
  });

  it('does not treat a tab-separated plain value as a header', () => {
    for (const plain of ['      - run:	echo |', '      - run:	echo >']) {
      const findings = scan(...stepsJob(plain, '          	not-script'));
      assert.equal(findings.length, 1, plain);
      assert.match(findings[0].reason, /tab indentation/);
    }
  });

  it('does not let a script tab hide a runs-on key written inside the script', () => {
    const findings = scan(
      'jobs:',
      '  a:',
      '    steps:',
      '      - run:	|',
      '          	x',
      '    runs-on: macos-latest',
    );
    assert.ok(findings.some((f) => /macOS/.test(f.reason)));
  });
});

describe('flow key and value boundaries (#1411)', () => {
  it('fails closed on a flow key whose colon has no separator after it', () => {
    for (const job of [
      '  a: { runs-on:macos-latest, steps: [] }',
      '  a: { runs-on:ubuntu-latest }',
    ]) {
      const findings = scan('jobs:', job);
      assert.ok(findings.length > 0, job);
      assert.match(findings[0].reason, /cannot read/);
    }
  });

  it('fails closed when a plain value swallows a missing mapping separator', () => {
    for (const job of [
      '  a: { runs-on: ubuntu-latest uses: ./x.yml }',
      '  a: { runs-on: ubuntu-latest, needs: b steps: [] }',
      '  a: { runs-on: [ubuntu-latest: x] }',
    ]) {
      const findings = scan('jobs:', job);
      assert.equal(findings.length, 1, job);
      assert.match(findings[0].reason, /cannot read/);
    }
    const direct = scan('jobs:', '  a:', '    runs-on: [ubuntu-latest: windows-latest]');
    assert.equal(direct.length, 1);
    assert.match(direct[0].reason, /cannot read/);
  });

  it('keeps accepting JSON-style keys and spaced mappings', () => {
    assert.deepEqual(scan('jobs:', '  a: { "runs-on":ubuntu-latest, steps: [] }'), []);
    assert.deepEqual(scan('jobs:', '  a: { runs-on: ubuntu-latest, steps: [], }'), []);
  });
});

describe('hosted runner label combinations (#1411)', () => {
  it('rejects mixed operating systems in every selector shape', () => {
    for (const selector of [
      ['    runs-on: [ubuntu-latest, windows-latest]'],
      ['    runs-on:', '      - ubuntu-24.04', '      - windows-2022'],
      ['    runs-on:', '    - windows-latest', '    - ubuntu-latest'],
    ]) {
      const findings = scan('jobs:', '  a:', ...selector);
      assert.equal(findings.length, 1, selector.join('|'));
      assert.match(findings[0].reason, /different operating systems/);
    }
    const flowMapped = scan('jobs:', '  a: { runs-on: [ubuntu-22.04, windows-2025], steps: [] }');
    assert.equal(flowMapped.length, 1);
    assert.match(flowMapped[0].reason, /different operating systems/);
  });

  it('accepts every singleton hosted label and same-family combinations', () => {
    for (const label of [
      'ubuntu-latest',
      'ubuntu-24.04',
      'ubuntu-22.04',
      'windows-latest',
      'windows-2025',
      'windows-2022',
    ]) {
      assert.deepEqual(scan('jobs:', '  a:', `    runs-on: ${label}`), [], label);
      assert.deepEqual(scan('jobs:', '  a:', `    runs-on: [${label}]`), [], label);
    }
    assert.deepEqual(scan('jobs:', '  a:', '    runs-on: [windows-latest, windows-2025]'), []);
  });

  it('rejects distinct hosted image versions of one family in every selector shape (#1434)', () => {
    for (const selector of [
      ['    runs-on: [ubuntu-24.04, ubuntu-22.04]'],
      ['    runs-on: [ubuntu-latest, ubuntu-22.04]'],
      ['    runs-on: [ubuntu-latest, ubuntu-24.04]'],
      ['    runs-on: [windows-latest, windows-2022]'],
      ['    runs-on:', '      - windows-2025', '      - windows-2022'],
      ['    runs-on:', '      - windows-2025', '      -\twindows-2022'],
      ['    runs-on:', '    - ubuntu-22.04', '    - ubuntu-latest'],
    ]) {
      const findings = scan('jobs:', '  a:', ...selector);
      assert.equal(findings.length, 1, selector.join('|'));
      assert.match(findings[0].reason, /different hosted image versions/);
    }
    const flowMapped = scan('jobs:', '  a: { runs-on: [ubuntu-22.04, ubuntu-24.04], steps: [] }');
    assert.equal(flowMapped.length, 1);
    assert.match(flowMapped[0].reason, /different hosted image versions/);
  });

  it('accepts repeated and aliased labels of the same image (#1434)', () => {
    assert.deepEqual(scan('jobs:', '  a:', '    runs-on: [ubuntu-22.04, ubuntu-22.04]'), []);
    assert.deepEqual(scan('jobs:', '  a:', '    runs-on: [windows-2025, windows-latest]'), []);
  });

  it('still reports macOS and unknown labels with their own cause', () => {
    const macos = scan('jobs:', '  a:', '    runs-on: [ubuntu-latest, macos-15]');
    assert.equal(macos.length, 1);
    assert.match(macos[0].reason, /macOS or dynamic/);
    const unknown = scan('jobs:', '  a:', '    runs-on: [windows-latest, self-hosted]');
    assert.equal(unknown.length, 1);
    assert.match(unknown[0].reason, /not a supported runner/);
  });
});
