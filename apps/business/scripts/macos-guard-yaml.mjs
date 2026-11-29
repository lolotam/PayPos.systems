// أدوات YAML صغيرة للحارس (#615): المسافة البادئة، وشرح التعليقات، وتحليل قيم flow
// (قوائم `[...]` وخرائط `{...}`) بنفس YAML.
//
// مفيش مكتبة YAML معتمدة في الريبو: `yaml` مجرد peer اختياري لـ vite و`js-yaml` اعتماد
// عابر لـ @redocly/openapi-core، والاتنين مش متعلنين في أي package.json ومش بيترجعوا من
// `apps/business/scripts`. وسكربت الفحص بيشتغل في شغلانة `changes` من غير `pnpm install`،
// فمفيش `node_modules` هناك أصلاً. فالتحليل مكتوب هنا باليد، وكل شكل من shapes YAML مش
// مفهوم بيتقفل (fail closed) بدل ما يعدّي من غير ما يتحسب.

/**
 * بيشيل تعليق YAML من سطر، من غير ما يمسّ التعليق اللي جوه علامات تنصيص.
 *
 * @param {string} line السطر كما هو
 * @returns {string} السطر من غير التعليق
 */
export function stripYamlComment(line) {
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

/**
 * عدد المسافات البادئة في السطر.
 *
 * @param {string} line السطر كما هو
 * @returns {number} عدد المسافات البادئة
 */
export function indentOf(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') count += 1;
  return count;
}

/**
 * سطور الملف: النص من غير تعليق، والمسافة البادئة، ورقم السطر، ونص السطر الأصلي.
 *
 * @param {string} content نص ملف YAML
 * @returns {{ raw: string, text: string, indent: number, line: number }[]}
 */
export function readLines(content) {
  return content.split(/\r?\n/).map((raw, index) => ({
    raw,
    text: stripYamlComment(raw),
    indent: indentOf(raw),
    line: index + 1,
  }));
}

/** سطر فيه محتوى فعلاً (مش سطر فاضي ولا تعليق). */
export function isContent(entry) {
  return entry.text.trim() !== '';
}

/** أول سطر فيه محتوى بعد السطر ده، ورقمه في المصفوفة. */
export function nextContentIndex(lines, from, end) {
  for (let index = from; index < end; index += 1) {
    if (isContent(lines[index])) return index;
  }
  return -1;
}

/** النص اتقفل (قوس flow اتقفل، أو تنصيق اتقفل)؟ */
export function isValueComplete(text) {
  if (flowDepth(text) > 0) return false;
  const quote = text[0];
  if (quote !== '"' && quote !== "'") return true;
  for (let index = 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
      continue;
    }
    if (text[index] === quote) return true;
  }
  return false;
}

/**
 * نص قيمة مجمّع من سطر والسطور اللي بعده: قيمة flow ممكن تتقفل في سطر تاني، والقيمة
 * اللي جوه تنصيص ممكن likewise.
 *
 * @param {object[]} lines سطور الملف
 * @param {number} index سطر بداية القيمة
 * @param {number} offset أول حرف من القيمة جوه السطر ده
 * @param {number} end آخر سطر مسموح يتقرا فيه
 * @returns {{ text: string, end: number }}
 */
export function mergeValueText(lines, index, offset, end) {
  let text = '';
  let current = index;
  while (current < end) {
    const entry = lines[current];
    text += current === index ? entry.text.slice(offset) : entry.text;
    if (isValueComplete(text)) return { text, end: current + 1 };
    current += 1;
  }
  return { text, end };
}

/**
 * بيشيل علامات التنصيص من قيمة نصية.
 *
 * @param {string} value القيمة
 * @returns {string} القيمة من غير تنصيص
 */
export function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && /^["'].*["']$/.test(trimmed)) return trimmed.slice(1, -1);
  return trimmed;
}

/**
 * بيفصل السطر لمفتاح وقيمة: المفتاح هو النص قبل أول `:` في العمق صفر، والقيمة هي اللي
 * بعده. الفواصل جوه flow أو جوه تنصيص مش بتعدّي. المفتاح بيتنصّ شيله، فالمفتاح المقتبس
 * (`"runs-on"`) بيفضل زي المفتاح العادي.
 *
 * @param {string} text نص السطر بعد إزالة التعليق
 * @returns {{ key: string, rest: string, valueStart: number } | null} المفتاح والقيمة وبداية القيمة
 */
export function splitKey(text) {
  let depth = 0;
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth -= 1;
      continue;
    }
    if (ch === ':' && depth === 0) {
      const next = text[index + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        let valueStart = index + 1;
        while (valueStart < text.length && /\s/.test(text[valueStart])) valueStart += 1;
        return {
          key: unquote(text.slice(0, index)),
          rest: text.slice(valueStart),
          valueStart,
        };
      }
    }
  }
  return null;
}

/**
 * سطر بيبدأ بعنصر قائمة (`- `)؟ عناصر القوائم من غير مسافة بعد الشرطة مش عناصر YAML.
 *
 * @param {string} text نص السطر بعد إزالة التعليق ومقلّم
 * @returns {boolean}
 */
export function isSequenceItem(text) {
  return text === '-' || text.startsWith('- ');
}

/**
 * عمق الأقواس المفتوحة في نص: 0 لما النص متكامل، وموجب لما ناقص.
 * التعبير `${{ ... }}` بيتحسب ك نص عادي لأنه جوه تنصيص دايمًا في flow.
 *
 * @param {string} text النص
 * @returns {number} عمق الأقواس
 */
export function flowDepth(text) {
  let depth = 0;
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (text.startsWith('${{', index)) {
      const end = text.indexOf('}}', index);
      index = end === -1 ? text.length : end + 1;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    else if (ch === ']' || ch === '}') depth -= 1;
  }
  return depth;
}

/**
 * بيقرا قيمة flow واحدة: قائمة `[...]` أو خريطة `{...}` أو قيمة عادية.
 *
 * @param {string} text النص
 * @param {number} start أول حرف للقيمة
 * @returns {{ node: object, end: number, complete: boolean }} الشجرة ونهايتها وهل القيمة متكاملة
 */
export function parseFlowValue(text, start) {
  const ch = text[start];
  if (ch === '[') return parseFlowSequence(text, start);
  if (ch === '{') return parseFlowMapping(text, start);
  return parseFlowScalar(text, start, false);
}

function parseFlowScalar(text, start, stopAtColon) {
  const quote = text[start];
  if (quote === '"' || quote === "'") return parseQuoted(text, start);
  if (text.startsWith('${{', start)) {
    const end = text.indexOf('}}', start + 3);
    const stop = end === -1 ? text.length : end + 2;
    return { node: { type: 'scalar', text: text.slice(start, stop), offset: start }, end: stop };
  }
  let end = start;
  while (end < text.length) {
    const ch = text[end];
    if (ch === ',' || ch === ']' || ch === '}') break;
    if (stopAtColon && ch === ':') break;
    end += 1;
  }
  return {
    node: { type: 'scalar', text: text.slice(start, end).trim(), offset: start },
    end,
  };
}

function parseQuoted(text, start) {
  const quote = text[start];
  let index = start + 1;
  let value = '';
  while (index < text.length) {
    const ch = text[index];
    if (quote === '"' && ch === '\\') {
      value += text[index + 1] ?? '';
      index += 2;
      continue;
    }
    if (quote === "'" && ch === "'" && text[index + 1] === "'") {
      value += "'";
      index += 2;
      continue;
    }
    if (ch === quote) {
      return { node: { type: 'scalar', text: value, offset: start }, end: index + 1 };
    }
    value += ch;
    index += 1;
  }
  return { node: { type: 'scalar', text: value, offset: start }, end: index };
}

function parseFlowSequence(text, start) {
  const elements = [];
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === ']') return { node: { type: 'seq', items: elements }, end: index + 1, complete: true };
    if (ch === ',' || /\s/.test(ch)) {
      index += 1;
      continue;
    }
    const before = index;
    const parsed = parseFlowValue(text, index);
    elements.push(parsed.node);
    index = parsed.end > before ? parsed.end : before + 1;
  }
  return { node: { type: 'seq', items: elements }, end: index, complete: false };
}

function parseFlowMapping(text, start) {
  const entries = [];
  let index = start + 1;
  while (index < text.length) {
    const ch = text[index];
    if (ch === '}') return { node: { type: 'map', entries }, end: index + 1, complete: true };
    if (ch === ',' || /\s/.test(ch)) {
      index += 1;
      continue;
    }
    const before = index;
    const key = parseFlowScalar(text, index, true);
    index = key.end > before ? key.end : before + 1;
    while (index < text.length && /\s/.test(text[index])) index += 1;
    let childNode = null;
    if (text[index] === ':') {
      index += 1;
      while (index < text.length && /\s/.test(text[index])) index += 1;
      if (index < text.length && text[index] !== ',' && text[index] !== '}') {
        const parsed = parseFlowValue(text, index);
        childNode = parsed.node;
        index = parsed.end > index ? parsed.end : index + 1;
      }
    }
    entries.push({ key: key.node.text, value: childNode });
  }
  return { node: { type: 'map', entries }, end: index, complete: false };
}
