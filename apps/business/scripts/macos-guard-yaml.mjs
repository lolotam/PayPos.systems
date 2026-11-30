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
    if (quote === '"' && ch === '\\') {
      index += 1;
    } else if (quote === "'" && ch === "'" && line[index + 1] === "'") {
      index += 1;
    } else if (quote === null && (ch === "'" || ch === '"')) {
      quote = ch;
    } else if (quote === ch) {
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
    if (quote === '"' && text[index] === '\\') {
      index += 1;
      continue;
    }
    if (quote === "'" && text[index] === "'" && text[index + 1] === "'") {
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
 * فك ترميز قيمة YAML نصية. القيمة العادية بتتر زي ما هي، والقيمة المقتبسة بعلامتين
 * بتتقري من جوّاها، و`''` جوه النص المقتبس معناها علامة تنصيص واحدة. أي هروب بbackslash
 * (أو علامة تنصيص ناقصة) مش مفهوم هنا، فالقيمة بتتقفل (fail closed) بدل ما الفاحص
 * يقارنها بنص تاني عن اللي GitHub بيفهمه.
 *
 * @param {string} value القيمة
 * @returns {{ text: string | null }} النص المقروء، أو null لما القيمة مش مفهومة
 */
export function decodeYamlText(value) {
  const trimmed = value.trim();
  const quote = trimmed[0];
  if (quote !== '"' && quote !== "'") {
    return { text: startsWithYamlIndicator(trimmed) ? null : trimmed };
  }
  if (trimmed.length < 2 || trimmed[trimmed.length - 1] !== quote) return { text: null };
  const body = trimmed.slice(1, -1);
  if (quote === '"') return { text: body.includes('\\') || body.includes('"') ? null : body };
  const decoded = body.replace(/''/g, '');
  return { text: decoded.includes("'") ? null : body.replace(/''/g, "'") };
}

/**
 * المؤشرات اللي بتغيّر بنية ملف YAML أو معنى القيمة (alias وanchor وtag وscalar block
 * وtoken محجوز): الفاحص مش بيفهمها، فأي قيمة عادية بتبدأ بيها بتتقفل (fail closed)
 * بدل ما تعدّي من غير ما تتحسب.
 *
 * @param {string} text النص
 * @returns {boolean}
 */
export function startsWithYamlIndicator(text) {
  return /^[&*!|>%@`]/.test(text) || /^[-?](\s|$)/.test(text);
}

/**
 * اسم مفتاح بسيط: حرف أو underscore ثم حروف وأرقام وشرطات، زي ما GitHub بيسمح لأسماء
 * الشغلانات وأسماء مفاتيح الشغلانة. أي مفتاح غير كده (فاضي، `<<`، تعبير، فيه مسافة)
 * مش مفهوم للفاحص، فبيتقفل.
 *
 * @param {string | null} key المفتاح بعد فك الترميز
 * @returns {boolean}
 */
export function isPlainKey(key) {
  return typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key);
}

/**
 * بيفصل السطر لمفتاح وقيمة: المفتاح هو النص قبل أول `:` في العمق صفر، والقيمة هي اللي
 * بعده. الفواصل جوه flow أو جوه تنصيص مش بتعدّي. المفتاح بيتفكّ ترميزه، فالمفتاح المقتبس
 * (`"runs-on"`) بيفضل زي المفتاح العادي؛ ومفتاح فيه هروب بbackslash بيفضل null (مش
 * مفهوم) عشان الفاحص يتقفل بدل ما يقارن المفتاح بنص تاني عن اللي GitHub بيفهمه.
 *
 * @param {string} text نص السطر بعد إزالة التعليق
 * @returns {{ key: string | null, rest: string, valueStart: number } | null} المفتاح والقيمة وبداية القيمة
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
          key: decodeYamlText(text.slice(0, index)).text,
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
    return {
      node: { type: 'scalar', text: text.slice(start, stop), offset: start, valid: true },
      end: stop,
    };
  }
  let end = start;
  while (end < text.length) {
    const ch = text[end];
    if (ch === ',' || ch === ']' || ch === '}') break;
    if (stopAtColon && ch === ':') break;
    end += 1;
  }
  const plain = text.slice(start, end).trim();
  return {
    node: { type: 'scalar', text: plain, offset: start, valid: !startsWithYamlIndicator(plain) },
    end,
  };
}

/**
 * قيمة مقتبسة في flow. `valid` بتبقى false لما النص فيه هروب بbackslash أو التنصيص
 * ناقص: GitHub بيقرا الهروب، والفاحص لأ، فالقيمة بتتقفل (fail closed).
 */
function parseQuoted(text, start) {
  const quote = text[start];
  let index = start + 1;
  let value = '';
  let valid = true;
  while (index < text.length) {
    const ch = text[index];
    if (quote === '"' && ch === '\\') {
      valid = false;
      index += 2;
      continue;
    }
    if (quote === "'" && ch === "'" && text[index + 1] === "'") {
      value += "'";
      index += 2;
      continue;
    }
    if (ch === quote) {
      return { node: { type: 'scalar', text: value, offset: start, valid }, end: index + 1 };
    }
    value += ch;
    index += 1;
  }
  return { node: { type: 'scalar', text: value, offset: start, valid: false }, end: index };
}

function skipFlowSpaces(text, from) {
  let index = from;
  while (index < text.length && /\s/.test(text[index])) index += 1;
  return index;
}

/** عنصر flow متداخل ناقص: عدم الاكتمال بيتعمّم على الأب (fail closed). */
function isBrokenChild(parsed) {
  return parsed.complete === false;
}

/**
 * قائمة flow `[...]`. العناصر لازم تتفصل بفاصلة واحدة بالظبط: فاصلة في الأول أو فاصلتين
 * ورا بعض أو عنصرين من غير فاصلة بينهم بيخلّوا القائمة `complete: false` (مش مفهومة)،
 * أما الفاصلة الأخيرة قبل `]` فمسموحة زي ما YAML بيسمح بيها.
 */
function parseFlowSequence(text, start) {
  const items = [];
  let index = skipFlowSpaces(text, start + 1);
  while (index < text.length) {
    if (text[index] === ']') {
      return { node: { type: 'seq', items }, end: index + 1, complete: true };
    }
    if (text[index] === ',') break;
    const parsed = parseFlowValue(text, index);
    if (isBrokenChild(parsed) || parsed.end <= index) break;
    items.push(parsed.node);
    index = skipFlowSpaces(text, parsed.end);
    if (text[index] === ',') index = skipFlowSpaces(text, index + 1);
    else if (text[index] !== ']') break;
  }
  return { node: { type: 'seq', items }, end: index, complete: false };
}

/**
 * خريطة flow `{...}`: نفس قاعدة الفواصل بتاعة القوائم. المفتاح من غير قيمة (`{a}`) مقبول
 * وقيمته null.
 */
function parseFlowMapping(text, start) {
  const entries = [];
  let index = skipFlowSpaces(text, start + 1);
  while (index < text.length) {
    if (text[index] === '}') {
      return { node: { type: 'map', entries }, end: index + 1, complete: true };
    }
    if (text[index] === ',') break;
    const key = parseFlowScalar(text, index, true);
    if (key.end <= index) break;
    index = skipFlowSpaces(text, key.end);
    let childNode = null;
    if (text[index] === ':') {
      index = skipFlowSpaces(text, index + 1);
      if (index < text.length && text[index] !== ',' && text[index] !== '}') {
        const parsed = parseFlowValue(text, index);
        if (isBrokenChild(parsed) || parsed.end <= index) break;
        childNode = parsed.node;
        index = skipFlowSpaces(text, parsed.end);
      }
    }
    entries.push({ key: key.node.text, keyValid: key.node.valid, value: childNode });
    if (text[index] === ',') index = skipFlowSpaces(text, index + 1);
    else if (text[index] !== '}') break;
  }
  return { node: { type: 'map', entries }, end: index, complete: false };
}
