// فاحص ملفات الـ workflows (#615): بيقفل أي runner على macOS أو تعبير ديناميكي أو reusable workflow
// في أي ملف تاني بره mobile.yml عشان دقايق macOS ما تتعدّاش من غير حراسة.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

    const runsOnMatch = trimmed.match(/^(?:-\s*)?["']?runs-on["']?\s*:\s*(.*)$/i);
    if (runsOnMatch !== null) {
      const rhs = runsOnMatch[1].trim();
      if (/macos/i.test(rhs) || rhs.includes('${{')) {
        findings.push(
          finding(
            filename,
            index + 1,
            lines[index],
            `${filename}:${index + 1} uses a macOS or dynamic runs-on outside mobile.yml`,
          ),
        );
      } else if (opensMultilineRunsOn(rhs)) {
        state.runsOnIndent = indent;
      }
      continue;
    }

    if (state.runsOnIndent !== null && (/macos/i.test(trimmed) || trimmed.includes('${{'))) {
      findings.push(
        finding(
          filename,
          index + 1,
          lines[index],
          `${filename}:${index + 1} uses a macOS or dynamic runs-on outside mobile.yml`,
        ),
      );
      continue;
    }

    if (/macos/i.test(trimmed)) {
      findings.push(
        finding(
          filename,
          index + 1,
          lines[index],
          `${filename}:${index + 1} references macos outside mobile.yml`,
        ),
      );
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
