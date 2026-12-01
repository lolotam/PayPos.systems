// شرط تحرير خانة macOS في mobile.yml (#1436): بيشتغل بعد قبول ناجح بس، ومعاه always() عشان
// يتحرر حتى لو الـ iOS فشل، ومش على الـ PR. الشرط بيتقرا من الملف نفسه وبيتقيّم هنا حرفياً.
// التشغيل: node --test apps/business/scripts/mobile-workflow-release.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const workflow = readFileSync(
  fileURLToPath(new URL('../../../.github/workflows/mobile.yml', import.meta.url)),
  'utf8',
).replace(/\r\n/g, '\n');

/** سطور شغلانة `macos-release` لحد أول شغلانة بعدها. */
function releaseJobLines() {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === '  macos-release:');
  assert.notEqual(start, -1, 'the macos-release job is missing');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

function releaseCondition() {
  const matches = releaseJobLines().filter((line) => /^ {4}if: /.test(line));
  assert.equal(matches.length, 1, 'the macos-release job needs exactly one if');
  return matches[0].replace(/^ {4}if: /, '').trim();
}

/** بيقيّم الجزء من لغة تعبيرات GitHub اللي الشرط ده بيستعمله بس، وبيرفض أي حاجة تانية. */
function evaluate(condition, context) {
  return condition.split(' && ').every((clause) => {
    if (clause === 'always()') return true;
    const comparison = /^([\w.-]+) (==|!=) '([\w-]+)'$/.exec(clause);
    assert.ok(comparison !== null, `unsupported clause: ${clause}`);
    const [, left, operator, right] = comparison;
    const values = {
      'github.event_name': context.event,
      'needs.macos-preflight.result': context.preflight,
    };
    assert.ok(left in values, `unsupported operand: ${left}`);
    return operator === '==' ? values[left] === right : values[left] !== right;
  });
}

describe('the macos-release condition (#1436)', () => {
  it('needs the admission job and the iOS job, and reads only the admission result', () => {
    const needs = releaseJobLines().find((line) => /^ {4}needs: /.test(line));
    assert.equal(needs?.trim(), 'needs: [macos-preflight, ios]');
    assert.doesNotMatch(releaseCondition(), /needs\.ios/);
  });

  it('releases after a successful admission on a push, whatever the iOS result', () => {
    for (const event of ['push', 'workflow_dispatch']) {
      assert.equal(evaluate(releaseCondition(), { event, preflight: 'success' }), true, event);
    }
  });

  it('does not release when the admission failed, was cancelled or was skipped', () => {
    for (const preflight of ['failure', 'cancelled', 'skipped']) {
      assert.equal(evaluate(releaseCondition(), { event: 'push', preflight }), false, preflight);
    }
  });

  it('never releases on a pull request', () => {
    assert.equal(
      evaluate(releaseCondition(), { event: 'pull_request', preflight: 'success' }),
      false,
    );
  });

  it('keeps always() so that a failed or cancelled iOS job still frees the slot', () => {
    assert.match(releaseCondition(), /^always\(\) && /);
  });
});
