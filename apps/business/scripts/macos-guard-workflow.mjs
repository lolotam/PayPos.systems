// فاحص ملفات الـ workflows (#615): بيقفل أي runner على macOS أو تعبير ديناميكي أو reusable workflow
// في أي ملف تاني بره mobile.yml عشان دقايق macOS ما تتعدّاش من غير حراسة.
//
// اللي بيتفحص هو إعداد الشغلانة بس: مفتاح `runs-on` (بأي شكل: سطر واحد، قائمة block،
// قائمة flow، أو خريطة flow) ونداء reusable workflow من مستوى الشغلانة. أي ذكر تاني لكلمة
// macOS (اسم خطوة، أمر، اسم artifact) مش اختيار runner، فمش بيقفلش الـ workflow.
//
// القاعدة: الفاحص بيقبل بس اللي بيفهمه صراحةً (allow-list). مفاتيح المستوى الأعلى وأسماء
// الشغلانات ومفاتيحها لازم تكون أسماء بسيطة، و`jobs:` لازم يكون خريطة block، وأي شكل تاني
// (قيمة inline، alias، anchor، tag، هروب بbackslash، مفتاح مدمج، شغلانة فاضية) بيتقفل (fail
// closed): السقف لازم ما ينزلش عن الصفر.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { finding, scanFlowRunner, scanRunnerBlock, unreadable } from './macos-guard-runner.mjs';
import {
  indentOf,
  isContent,
  isPlainKey,
  isSequenceItem,
  mergeValueText,
  nextContentIndex,
  parseFlowValue,
  readLines,
  splitKey,
  stripYamlComment,
} from './macos-guard-yaml.mjs';

/** مفاتيح الـ schema اللي الفاحص بيعتمد على كتابتها بالحروف الصغيرة بالظبط. */
const SCHEMA_KEYS = new Set(['jobs', 'runs-on', 'uses', 'steps']);

/** المفتاح هو اسم مفتاح schema مكتوب بحروف مختلفة (`Runs-On`)؟ ده مش مفهوم، فبيتقفل. */
function isCaseVariantKey(key) {
  return SCHEMA_KEYS.has(key.toLowerCase()) && !SCHEMA_KEYS.has(key);
}

/** نهاية جسم الشغلانة: أول سطر فيه محتوى بمسافة بادئة أصغر من أو تساوي مسافة الشغلانة. */
function findJobBodyEnd(lines, from, jobIndent) {
  for (let index = from; index < lines.length; index += 1) {
    if (isContent(lines[index]) && lines[index].indent <= jobIndent) return index;
  }
  return lines.length;
}

function reusableCall(context, lineIndex) {
  const { filename, lines } = context;
  return finding(
    context,
    lineIndex,
    `${filename}:${lines[lineIndex].line} calls a reusable workflow outside mobile.yml`,
  );
}

/**
 * جسم الشغلانة بالشكل block: المفاتيح المباشرة للشغلانة بس (مش اللي جوه `steps`)،
 * وندعوة الـ reusable workflow على مستوى الشغلانة. كل مفتاح مباشر لازم يكون اسم بسيط
 * مفهوم، والسطر اللي أقل مسافة من المفاتيح المباشرة مش مفهوم.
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
  let runnerKeys = 0;
  let usesKeys = 0;
  let index = start;
  while (index < end) {
    const entry = lines[index];
    if (!isContent(entry) || entry.indent > childIndent) {
      index += 1;
      continue;
    }
    if (entry.indent < childIndent) {
      findings.push(unreadable(context, index, 'job key'));
      index += 1;
      continue;
    }
    // عنصر قائمة على نفس مسافة المفاتيح: ده tail القائمة من غير مسافة بادئة بتاعت
    // `steps` أو `needs`، فمش مفتاح مستقل.
    if (isSequenceItem(entry.text.trim())) {
      index += 1;
      continue;
    }
    const parsed = splitKey(entry.text.trim());
    if (parsed === null || !isPlainKey(parsed.key) || isCaseVariantKey(parsed.key)) {
      findings.push(unreadable(context, index, 'job key'));
      index += 1;
    } else if (parsed.key === 'steps') {
      index = skipSteps(lines, index, end, childIndent);
    } else if (parsed.key === 'uses') {
      usesKeys += 1;
      findings.push(reusableCall(context, index));
      index += 1;
    } else if (parsed.key === 'runs-on') {
      runnerKeys += 1;
      if (runnerKeys > 1) findings.push(unreadable(context, index, 'duplicate runner selector'));
      const scanned = scanRunnerBlock(context, index, end, childIndent);
      findings.push(...scanned.findings);
      index = Math.max(scanned.next, index + 1);
    } else {
      index += 1;
    }
  }
  if (runnerKeys === 0 && usesKeys === 0) {
    findings.push(unreadable(context, start - 1, 'job without a runner selector'));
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
    if (!isContent(entry) || entry.indent > childIndent) {
      cursor += 1;
    } else if (entry.indent === childIndent && isSequenceItem(entry.text.trim())) {
      cursor += 1;
    } else {
      break;
    }
  }
  return cursor;
}

/**
 * الشغلانة بالشكل flow (`name: { ... }`): `runs-on` و`uses` على مستوى الخريطة بس. كل
 * مفتاح لازم يكون اسم بسيط مقروء، ومفيش نص بعد قفلة الخريطة.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر الشغلانة
 * @param {number} end آخر سطر مسموح
 * @param {number} offset أول حرف من قيمة الشغلانة جوه السطر
 * @returns {object[]} الملاحظات
 */
function scanJobFlow(context, index, end, offset) {
  const { lines } = context;
  const merged = mergeValueText(lines, index, offset, end);
  const parsed = parseFlowValue(merged.text, 0);
  const complete = parsed.complete && parsed.node.type === 'map';
  if (!complete || merged.text.slice(parsed.end).trim() !== '') {
    return [unreadable(context, index, 'job')];
  }
  const findings = [];
  let runnerKeys = 0;
  let usesKeys = 0;
  for (const member of parsed.node.entries) {
    if (!member.keyValid || !isPlainKey(member.key) || isCaseVariantKey(member.key)) {
      findings.push(unreadable(context, index, 'job key'));
    } else if (member.key === 'uses') {
      usesKeys += 1;
      findings.push(reusableCall(context, index));
    } else if (member.key === 'runs-on') {
      runnerKeys += 1;
      if (runnerKeys > 1) findings.push(unreadable(context, index, 'duplicate runner selector'));
      findings.push(...scanFlowRunner(context, index, member.value));
    }
  }
  if (runnerKeys === 0 && usesKeys === 0) {
    findings.push(unreadable(context, index, 'job without a runner selector'));
  }
  return findings;
}

/**
 * الشغلانة الواحدة: شكل flow على سطر (أو أكتر)، أو جسم block تحتها. اسم الشغلانة لازم يكون
 * اسم بسيط، وقيمتها لازم تكون خريطة flow أو جسم block، وأي قيمة تانية على نفس السطر
 * (alias، scalar) أو شغلانة فاضية أو عنصر قائمة مش مفهوم.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر الشغلانة
 * @param {number} bodyEnd آخر سطر جوه الشغلانة
 * @returns {object[]} الملاحظات
 */
function scanJob(context, index, bodyEnd) {
  const { lines } = context;
  const entry = lines[index];
  const parsed = splitKey(entry.text.trim());
  if (parsed === null || !isPlainKey(parsed.key)) return [unreadable(context, index, 'job')];
  const rest = parsed.rest.trim();
  if (rest.startsWith('{')) {
    const leading = entry.text.length - entry.text.trimStart().length;
    return scanJobFlow(context, index, bodyEnd, leading + parsed.valueStart);
  }
  if (rest !== '') return [unreadable(context, index, 'job')];
  const child = nextContentIndex(lines, index + 1, bodyEnd);
  if (child === -1) return [unreadable(context, index, 'job')];
  return scanJobBody(context, index + 1, bodyEnd, lines[child].indent);
}

/**
 * مفاتيح المستوى الأعلى (من غير مسافة بادئة): كل مفتاح لازم يكون اسم بسيط مقروء،
 * و`jobs` لازم يظهر مرة واحدة بالظبط. أي سطر تاني على المستوى الأعلى غير عنصر قائمة
 * أو بداية المستند (`---` في أول الملف) مش مفهوم.
 *
 * @param {object} context الملف وسطوره
 * @returns {{ jobsIndex: number, findings: object[] }}
 */
function scanTopLevel(context) {
  const { lines } = context;
  const findings = [];
  let jobsIndex = -1;
  let seenContent = false;
  for (let index = 0; index < lines.length; index += 1) {
    const entry = lines[index];
    if (!isContent(entry) || entry.indent !== 0) continue;
    const text = entry.text.trim();
    const isFirst = !seenContent;
    seenContent = true;
    if (isSequenceItem(text) || (isFirst && text === '---')) continue;
    const parsed = splitKey(text);
    if (parsed === null || !isPlainKey(parsed.key) || isCaseVariantKey(parsed.key)) {
      findings.push(unreadable(context, index, 'top-level key'));
    } else if (parsed.key === 'jobs' && jobsIndex !== -1) {
      findings.push(unreadable(context, index, 'second jobs key'));
    } else if (parsed.key === 'jobs') {
      jobsIndex = index;
    }
  }
  return { jobsIndex, findings };
}

/**
 * كل شغلانات `jobs:` بالشكل block. قيمة `jobs` inline (خريطة flow أو alias أو أي قيمة
 * على نفس السطر) مش مدعومة، فبتتقفل بدل ما تتفحص بماسح تاني.
 *
 * @param {object} context الملف وسطوره
 * @param {number} jobsIndex سطر `jobs`
 * @returns {object[]} الملاحظات
 */
function scanJobs(context, jobsIndex) {
  const { lines } = context;
  const rest = splitKey(lines[jobsIndex].text.trim()).rest.trim();
  if (rest !== '') return [unreadable(context, jobsIndex, 'jobs value')];
  const firstJob = nextContentIndex(lines, jobsIndex + 1, lines.length);
  if (firstJob === -1 || lines[firstJob].indent === 0) {
    return [unreadable(context, jobsIndex, 'jobs value')];
  }
  const jobIndent = lines[firstJob].indent;
  const findings = [];
  let index = firstJob;
  while (index !== -1) {
    if (lines[index].indent === 0) break;
    if (lines[index].indent < jobIndent) {
      findings.push(unreadable(context, index, 'job'));
      break;
    }
    const bodyEnd = findJobBodyEnd(lines, index + 1, jobIndent);
    findings.push(...scanJob(context, index, bodyEnd));
    index = nextContentIndex(lines, bodyEnd, lines.length);
  }
  return findings;
}

/** رأس block scalar (`|` أو `>` مع chomping أو رقم إزاحة) في آخر قيمة السطر. */
const BLOCK_SCALAR_HEADER = /(?:^|[:-]\s+)[|>](?:[+-]?[1-9]?|[1-9][+-])\s*$/;

/**
 * أول سطر فيه Tab في المسافة البادئة البنيوية. محتوى block scalar (`run: |`) مش بنية
 * YAML: السطور الأعمق من سطر الرأس بتتخطى، فـTab جوه سكريبت مقبول. أي Tab في مسافة سطر
 * مش أعمق من الرأس (أو قبل أي رأس) بيفضل مقفول.
 *
 * @param {string[]} rawLines سطور الملف
 * @returns {number} رقم السطر (من 1)، أو -1 لما مفيش
 */
function findTabIndentedLine(rawLines) {
  let blockIndent = -1;
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    const indent = indentOf(raw);
    if (blockIndent >= 0) {
      if (raw.trim() === '' || indent > blockIndent) continue;
      blockIndent = -1;
    }
    if (raw[indent] === '\t') return index + 1;
    if (BLOCK_SCALAR_HEADER.test(stripYamlComment(raw).trimEnd())) blockIndent = indent;
  }
  return -1;
}

/**
 * فواصل سطور مش LF أو CRLF (CR لوحده، أو NEL أو U+2028 أو U+2029) وTab في المسافة
 * البادئة البنيوية: YAML parsers مختلفة بتفهمها بشكل مختلف عن الفاحص، فالملف كله بيتقفل.
 * محتوى block scalar الحرفي مش بنية، فالـTab جواه مقبول.
 *
 * @param {string} filename اسم الملف للتقرير
 * @param {string} content نص ملف YAML
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string } | null}
 */
function findAmbiguousWhitespace(filename, content) {
  const rawLines = content.split('\n').map((raw) => raw.replace(/\r$/, ''));
  const separator = /\r(?!\n)|[\u0085\u2028\u2029]/.exec(content);
  const separatorLine =
    separator === null ? -1 : content.slice(0, separator.index).split('\n').length;
  const lineNumber = [separatorLine, findTabIndentedLine(rawLines)]
    .filter((n) => n > 0)
    .sort((x, y) => x - y)[0];
  if (lineNumber === undefined) return null;
  const line = rawLines[lineNumber - 1];
  return {
    filename,
    lineNumber,
    line,
    reason: `${filename}:${lineNumber} has an ambiguous line separator or tab indentation the guard cannot read`,
  };
}

/**
 * بيفحص محتوى ملف workflow واحد ويرجع السطور اللي تقدر تشغل macOS بره الحارس، وأي
 * شكل مش مفهوم. ملف من غير محتوى مفيهوش حاجة يشغّلها.
 *
 * @param {string} filename اسم الملف للتقرير
 * @param {string} content نص ملف YAML
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }[]}
 */
export function findUnguardedMacosWorkflowLines(filename, content) {
  const ambiguous = findAmbiguousWhitespace(filename, content);
  if (ambiguous !== null) return [ambiguous];
  const context = { filename, lines: readLines(content) };
  const firstContent = nextContentIndex(context.lines, 0, context.lines.length);
  if (firstContent === -1) return [];
  const { jobsIndex, findings } = scanTopLevel(context);
  if (jobsIndex === -1) {
    return [...findings, unreadable(context, firstContent, 'workflow without a jobs key')];
  }
  return [...findings, ...scanJobs(context, jobsIndex)];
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
