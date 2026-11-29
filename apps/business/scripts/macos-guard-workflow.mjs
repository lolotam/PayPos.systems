// فاحص ملفات الـ workflows (#615): بيقفل أي runner على macOS أو تعبير ديناميكي أو reusable workflow
// في أي ملف تاني بره mobile.yml عشان دقايق macOS ما تتعدّاش من غير حراسة.
//
// اللي بيتفحص هو إعداد الشغلانة بس: مفتاح `runs-on` (بأي شكل: سطر واحد، قائمة block،
// قائمة flow، أو خريطة flow) ونداء reusable workflow من مستوى الشغلانة. أي ذكر تاني لكلمة
// macOS (اسم خطوة، أمر، اسم artifact) مش اختيار runner، فمش بيقفلش الـ workflow. والشكل
// اللي الفاحص مش فاهمه بيتقفل (fail closed): السقف لازم ما ينزلش عن الصفر.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  isContent,
  isSequenceItem,
  mergeValueText,
  nextContentIndex,
  parseFlowValue,
  readLines,
  splitKey,
  unquote,
} from './macos-guard-yaml.mjs';

/** قيمة اختيار الـ runner: بتختار macOS أو بتعبير ديناميكي، وكلاهما لازم يتقفل. */
function selectsMacosOrDynamic(value) {
  return /macos/i.test(value) || value.includes('${{');
}

function finding(context, lineIndex, reason) {
  const { filename, lines } = context;
  return {
    filename,
    lineNumber: lines[lineIndex].line,
    line: lines[lineIndex].raw,
    reason,
  };
}

/** المفتاح على مستوى الملف (بدون مسافة بادئة). */
function findTopLevelKey(lines, key) {
  for (let index = 0; index < lines.length; index += 1) {
    const entry = lines[index];
    if (!isContent(entry) || entry.indent !== 0) continue;
    const parsed = splitKey(entry.text.trim());
    if (parsed !== null && parsed.key === key) return index;
  }
  return -1;
}

/** نهاية جسم الشغلانة: أول سطر فيه محتوى بمسافة بادئة أصغر من أو=zاوية لمساحة الشغلانة. */
function findJobBodyEnd(lines, from, jobIndent) {
  for (let index = from; index < lines.length; index += 1) {
    if (isContent(lines[index]) && lines[index].indent <= jobIndent) return index;
  }
  return lines.length;
}

/**
 * توكنز اختيار الـ runner من قيمة واحدة: قيمة عادية أو قائمة flow. أي شكل تاني (خريطة
 * flow، قيمة ناقصة) مش مفهوم، فالفاحص بيرفضه بدل ما يعدّيه.
 *
 * @param {string} text نص القيمة
 * @returns {{ tokens: string[], understood: boolean }}
 */
function runnerTokens(text) {
  const trimmed = text.trim();
  if (trimmed === '') return { tokens: [], understood: true };
  if (trimmed.startsWith('{')) return { tokens: [], understood: false };
  if (!trimmed.startsWith('[')) return { tokens: [unquote(trimmed)], understood: true };
  const parsed = parseFlowValue(trimmed, 0);
  if (!parsed.complete || parsed.node.type !== 'seq') return { tokens: [], understood: false };
  const tokens = [];
  for (const element of parsed.node.items) {
    if (element.type !== 'scalar') return { tokens: [], understood: false };
    tokens.push(unquote(element.text));
  }
  return { tokens, understood: true };
}

/** الفحوصات على توكنز اختيار الـ runner. */
function checkRunnerTokens(context, tokens, understood, lineIndex) {
  const { filename, lines } = context;
  if (!understood) {
    return [
      finding(
        context,
        lineIndex,
        `${filename}:${lines[lineIndex].line} has a runner selector the guard cannot read`,
      ),
    ];
  }
  const findings = [];
  for (const token of tokens) {
    if (!selectsMacosOrDynamic(token)) continue;
    findings.push(
      finding(
        context,
        lineIndex,
        `${filename}:${lines[lineIndex].line} uses a macOS or dynamic runs-on outside mobile.yml`,
      ),
    );
  }
  return findings;
}

/**
 * فاحص قيمة `runs-on` جوه جسم الشغلانة (الشكل block): سطر واحد، أو قائمة block (مزاحة أو
 * على نفس المسافة)، أو block scalar.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر `runs-on`
 * @param {number} end آخر سطر جوه جسم الشغلانة
 * @param {number} childIndent مسافة المفاتيح المباشرة للشغلانة
 * @returns {object[]} الملاحظات
 */
function scanRunnerBlock(context, index, end, childIndent) {
  const { lines } = context;
  const entry = lines[index];
  const trimmed = entry.text.trim();
  const parsed = splitKey(trimmed);
  const rest = parsed.rest.trim();
  if (rest === '') return scanRunnerEmptyValue(context, index, end, childIndent);
  if (rest.startsWith('|') || rest.startsWith('>')) {
    return scanRunnerScalarBlock(context, index, end, childIndent);
  }
  const offset = entry.text.length - trimmed.length + parsed.valueStart;
  const merged = mergeValueText(lines, index, offset, end);
  const value = runnerTokens(merged.text);
  return checkRunnerTokens(context, value.tokens, value.understood, index);
}

/** قيمة `runs-on` على سطر تاني: قائمة block أو خريطة (وهي مش اختيار runner مفهوم). */
function scanRunnerEmptyValue(context, index, end, childIndent) {
  const { lines } = context;
  const next = nextContentIndex(lines, index + 1, end);
  if (next === -1) return checkRunnerTokens(context, [], false, index);
  if (isSequenceItem(lines[next].text.trim())) {
    return scanRunnerSequence(context, index, next, end);
  }
  if (lines[next].indent > childIndent) {
    return checkRunnerTokens(context, [], false, next);
  }
  return checkRunnerTokens(context, [], false, index);
}

/** قائمة block تحت `runs-on`: عناصرها بنفس المسافة، ومزاحة أو على نفس مسافة المفتاح. */
function scanRunnerSequence(context, keyIndex, start, end) {
  const { lines } = context;
  const itemIndent = lines[start].indent;
  const tokens = [];
  let understood = true;
  let index = start;
  while (index < end) {
    const entry = lines[index];
    if (!isContent(entry) || entry.indent !== itemIndent) break;
    if (!isSequenceItem(entry.text.trim())) break;
    const value = runnerTokens(entry.text.trim().slice(1).trim());
    if (!value.understood) {
      understood = false;
      break;
    }
    tokens.push(...value.tokens);
    index += 1;
  }
  return checkRunnerTokens(context, tokens, understood, keyIndex);
}

/** block scalar تحت `runs-on`: محتواه هو القيمة نفسها. */
function scanRunnerScalarBlock(context, index, end, childIndent) {
  const { lines } = context;
  const tokens = [];
  let cursor = index + 1;
  while (cursor < end) {
    const entry = lines[cursor];
    if (!isContent(entry)) {
      cursor += 1;
      continue;
    }
    if (entry.indent <= childIndent) break;
    tokens.push(entry.text.trim());
    cursor += 1;
  }
  return checkRunnerTokens(context, tokens, tokens.length > 0, index);
}

/**
 * جسم الشغلانة بالشكل block: المفاتيح المباشرة للشغلانة بس (مش اللي جوه `steps`)،
 * وندعوة الـ reusable workflow على مستوى الشغلانة.
 *
 * @param {object} context الملف وسطوره
 * @param {number} start أول سطر جوه جسم الشغلانة
 * @param {number} end آخر سطر جوه جسم الشغلانة
 * @param {number} childIndent مسافة المفاتيح المباشرة
 * @returns {object[]} الملاحظات
 */
function scanJobBody(context, start, end, childIndent) {
  const { lines } = context;
  const findings = [];
  let index = start;
  while (index < end) {
    const entry = lines[index];
    if (!isContent(entry) || entry.indent !== childIndent) {
      index += 1;
      continue;
    }
    // عنصر قائمة على نفس مسافة المفاتيح: ده tail القائمة من غير مسافة بادئة بتاعت
    // `runs-on` (أو `steps`، وده بيتخطّى لوحده)، فمش مفتاح مستقل.
    if (isSequenceItem(entry.text.trim())) {
      index += 1;
      continue;
    }
    const parsed = splitKey(entry.text.trim());
    if (parsed === null) {
      index += 1;
      continue;
    }
    if (parsed.key === 'steps') {
      index = skipSteps(lines, index, end, childIndent);
      continue;
    }
    if (parsed.key === 'uses') {
      findings.push(
        finding(
          context,
          index,
          `${context.filename}:${entry.line} calls a reusable workflow outside mobile.yml`,
        ),
      );
      index += 1;
      continue;
    }
    if (parsed.key === 'runs-on') {
      findings.push(...scanRunnerBlock(context, index, end, childIndent));
      index += 1;
      continue;
    }
    index += 1;
  }
  return findings;
}

/**
 * تخطي شجرة `steps`: عناصرها أعمق من المفتاح، أو على نفس مساحته (قائمة من غير مسافة
 * بادئة). أي مفتاح تاني على نفس المسافة بيقفل الشجرة.
 */
function skipSteps(lines, index, end, childIndent) {
  let cursor = index + 1;
  while (cursor < end) {
    const entry = lines[cursor];
    if (entry.indent > childIndent) {
      cursor += 1;
      continue;
    }
    if (entry.indent === childIndent && isSequenceItem(entry.text.trim())) {
      cursor += 1;
      continue;
    }
    break;
  }
  return cursor;
}

/**
 * الشغلانة بالشكل flow (`name: { ... }`): `runs-on` و`uses` على مستوى الخريطة بس.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر الشغلانة
 * @param {number} end آخر سطر مسموح
 * @returns {object[]} الملاحظات
 */
function scanJobFlow(context, index, end) {
  const { filename, lines } = context;
  const entry = lines[index];
  const offset = entry.text.indexOf('{');
  if (offset === -1) return [];
  const merged = mergeValueText(lines, index, offset, end);
  const parsed = parseFlowValue(merged.text, 0);
  if (!parsed.complete || parsed.node.type !== 'map') {
    return [finding(context, index, `${filename}:${entry.line} has a job the guard cannot read`)];
  }
  const findings = [];
  for (const member of parsed.node.entries) {
    if (member.key === 'uses') {
      findings.push(
        finding(
          context,
          index,
          `${filename}:${entry.line} calls a reusable workflow outside mobile.yml`,
        ),
      );
      continue;
    }
    if (member.key !== 'runs-on') continue;
    findings.push(...scanFlowRunner(context, index, member.value));
  }
  return findings;
}

/** قيمة `runs-on` جوه خريطة flow الشغلانة. */
function scanFlowRunner(context, lineIndex, node) {
  const { filename, lines } = context;
  if (node === null || node.type === 'map') {
    return [
      finding(
        context,
        lineIndex,
        `${filename}:${lines[lineIndex].line} has a runner selector the guard cannot read`,
      ),
    ];
  }
  const tokens =
    node.type === 'seq'
      ? node.items
          .filter((element) => element.type === 'scalar')
          .map((element) => unquote(element.text))
      : [unquote(node.text)];
  return checkRunnerTokens(context, tokens, true, lineIndex);
}

/**
 * بيفحص محتوى ملف workflow واحد ويرجع السطور اللي تقدر تشغل macOS بره الحارس.
 *
 * @param {string} filename اسم الملف للتقرير
 * @param {string} content نص ملف YAML
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }[]}
 */
export function findUnguardedMacosWorkflowLines(filename, content) {
  const context = { filename, lines: readLines(content) };
  const { lines } = context;
  const jobsIndex = findTopLevelKey(lines, 'jobs');
  if (jobsIndex === -1) return [];
  const firstJob = nextContentIndex(lines, jobsIndex + 1, lines.length);
  if (firstJob === -1) return [];
  const jobIndent = lines[firstJob].indent;
  const findings = [];
  let index = firstJob;
  while (index !== -1) {
    if (lines[index].indent < jobIndent) break;
    const bodyEnd = findJobBodyEnd(lines, index + 1, jobIndent);
    findings.push(...scanJob(context, index, bodyEnd));
    index = nextContentIndex(lines, bodyEnd, lines.length);
  }
  return findings;
}

/**
 * الشغلانة الواحدة: شكل flow على سطر واحد، أو جسم block تحتها.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر الشغلانة
 * @param {number} bodyEnd آخر سطر جوه الشغلانة
 * @returns {object[]} الملاحظات
 */
function scanJob(context, index, bodyEnd) {
  const { lines } = context;
  const trimmed = lines[index].text.trim();
  const withoutDash = trimmed.startsWith('- ') ? trimmed.slice(2) : trimmed;
  const parsed = splitKey(withoutDash);
  if (parsed !== null && parsed.rest.trim().startsWith('{')) {
    return scanJobFlow(context, index, bodyEnd);
  }
  const child = nextContentIndex(lines, index + 1, bodyEnd);
  if (child === -1) return [];
  return scanJobBody(context, index + 1, bodyEnd, lines[child].indent);
}

/**
 * بيفحص كل ملفات workflows في المجلد ما عدا mobile.yml.
 *
 * @param {string} directory مسار مجلد .github/workflows
 * @param {{ exclude?: string[] }} options أسماء ملفات تتستثنى
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }[]}
 */
export function scanWorkflowDirectory(directory, { exclude = ['mobile.yml'] } = {}) {
  const excluded = new Set(exclude);
  const findings = [];
  for (const entry of readdirSync(directory).sort()) {
    if (!/\.ya?ml$/i.test(entry) || excluded.has(entry)) continue;
    const content = readFileSync(join(directory, entry), 'utf8');
    findings.push(...findUnguardedMacosWorkflowLines(entry, content));
  }
  return findings;
}
