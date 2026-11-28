// فاحص ملفات الـ workflows (#615): بيقفل أي runner على macOS أو تعبير ديناميكي أو reusable workflow
// في أي ملف تاني بره mobile.yml عشان دقايق macOS ما تتعدّاش من غير حراسة.
// اللي بيتفحص هو إعداد الشغلانة بس: مفتاح `runs-on` (بأي شكل) ونداء reusable workflow من مستوى
// الشغلانة. أي ذكر تاني لكلمة macOS (اسم خطوة، أمر، اسم artifact) مش اختيار runner، فمش
// بيقفلش الـ workflow.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// `runs-on` ممكن يكون سطر لوحده (شكل block) أو جوه خريطة flow (`{ runs-on: ... }`)،
// والاتنين بيتبقروا. المفتاح بيتقرا بحرفه (GitHub بيقبل `runs-on` بس)، واللي بيتفحص هو
// المفتاح لا أي نص فيه الكلمة.
const BLOCK_RUNS_ON = /^(?:-\s*)?["']?runs-on["']?\s*:\s*(.*)$/;
const FLOW_RUNS_ON = /[{,]\s*["']?runs-on["']?\s*:\s*("[^"]*"|'[^']*'|[^,}]*)/g;

/** بيشيل تعليقات YAML بره علامات التنصيص عشان ما تطلعش إنذار غلط. */
function stripYamlComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (quote === ch && line[index - 1] !== '\\') {
      quote = null;
    } else if (quote === null && ch === '#' && (index === 0 || /\s/.test(line[index - 1]))) {
      return line.slice(0, index);
    }
  }
  return line;
}

function indentOf(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') count += 1;
  return count;
}

function isUnclosedQuote(rhs) {
  return (
    (rhs.startsWith("'") && (rhs.length === 1 || !rhs.endsWith("'"))) ||
    (rhs.startsWith('"') && (rhs.length === 1 || !rhs.endsWith('"')))
  );
}

function opensMultilineRunsOn(rhs) {
  return (
    rhs === '' ||
    rhs.startsWith('[') ||
    rhs.startsWith('{') ||
    rhs.startsWith('>') ||
    rhs.startsWith('|') ||
    isUnclosedQuote(rhs)
  );
}

/** قيمة اختيار الـ runner: بتختار macOS أو بتعبير ديناميكي، وكلاهما لازم يتقفل. */
function selectsMacosOrDynamic(value) {
  return /macos/i.test(value) || value.includes('${{');
}

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && /^["'].*["']$/.test(trimmed)) return trimmed.slice(1, -1);
  return trimmed;
}

function updateJobContext(state, indent, trimmed) {
  if (indent === 0) {
    state.inJobs = /^jobs\s*:/.test(trimmed);
    state.jobIndent = null;
    state.stepsIndent = null;
    return;
  }
  if (!state.inJobs) return;
  const isListItem = /^-\s*/.test(trimmed);
  if (
    state.stepsIndent !== null &&
    (indent < state.stepsIndent || (!isListItem && indent === state.stepsIndent))
  ) {
    state.stepsIndent = null;
  }
  if (!isListItem && (state.jobIndent === null || indent <= state.jobIndent)) {
    state.jobIndent = indent;
    state.stepsIndent = null;
    return;
  }
  if (state.stepsIndent === null && !isListItem && /^steps\s*:/.test(trimmed)) {
    state.stepsIndent = indent;
  }
}

function finding(filename, lineNumber, line, reason) {
  return { filename, lineNumber, line, reason };
}

/** قيم `runs-on` اللي جوه خريطة flow على نفس السطر. */
function flowRunsOnValues(trimmed) {
  const values = [];
  FLOW_RUNS_ON.lastIndex = 0;
  let match = FLOW_RUNS_ON.exec(trimmed);
  while (match !== null) {
    values.push(unquote(match[1]));
    match = FLOW_RUNS_ON.exec(trimmed);
  }
  return values;
}

/**
 * بيفحص محتوى ملف workflow واحد ويرجع السطور اللي تقدر تشغل macOS بره الحارس.
 *
 * @param {string} filename اسم الملف للتقرير
 * @param {string} content نص ملف YAML
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }[]}
 */
export function findUnguardedMacosWorkflowLines(filename, content) {
  const findings = [];
  const state = { inJobs: false, jobIndent: null, stepsIndent: null, runsOnIndent: null };
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const clean = stripYamlComment(lines[index]);
    const trimmed = clean.trim();
    if (trimmed === '') continue;

    const indent = indentOf(clean);
    updateJobContext(state, indent, trimmed);
    if (state.runsOnIndent !== null && indent <= state.runsOnIndent) state.runsOnIndent = null;

    const runnerReason = `${filename}:${index + 1} uses a macOS or dynamic runs-on outside mobile.yml`;

    const blockMatch = BLOCK_RUNS_ON.exec(trimmed);
    if (blockMatch !== null) {
      const rhs = blockMatch[1].trim();
      if (selectsMacosOrDynamic(rhs)) {
        findings.push(finding(filename, index + 1, lines[index], runnerReason));
      } else if (opensMultilineRunsOn(rhs)) {
        state.runsOnIndent = indent;
      }
      continue;
    }

    const flowValues = flowRunsOnValues(trimmed);
    if (flowValues.some((value) => selectsMacosOrDynamic(value))) {
      findings.push(finding(filename, index + 1, lines[index], runnerReason));
      continue;
    }

    // سطر تكملة قيمة `runs-on` المفتوحة على سطرين.
    if (state.runsOnIndent !== null && selectsMacosOrDynamic(trimmed)) {
      findings.push(finding(filename, index + 1, lines[index], runnerReason));
      continue;
    }

    const inJobBody = state.inJobs && state.jobIndent !== null && state.stepsIndent === null;
    const isBlockJobUses =
      inJobBody && indent > state.jobIndent && /^["']?uses["']?\s*:/.test(trimmed);
    const isFlowJobUses =
      inJobBody && indent >= state.jobIndent && /(?:^|[{,])\s*["']?uses["']?\s*:/.test(trimmed);
    if (isBlockJobUses || isFlowJobUses) {
      findings.push(
        finding(
          filename,
          index + 1,
          lines[index],
          `${filename}:${index + 1} calls a reusable workflow outside mobile.yml`,
        ),
      );
    }
  }
  return findings;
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
