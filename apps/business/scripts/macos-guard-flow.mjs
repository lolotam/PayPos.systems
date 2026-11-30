// محلل قيم flow في YAML للحارس (#615، #1411): قوائم `[...]` وخرائط `{...}` وقيمة عادية.
// أي حد بين مفتاح وقيمة أو بين عنصرين مش واضح بيتقفل (fail closed) بدل ما يتخمّن.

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
  let ambiguous = false;
  while (end < text.length) {
    const ch = text[end];
    if (ch === ',' || ch === ']' || ch === '}') break;
    if (ch === '[' || ch === '{') ambiguous = true;
    if (ch === ':') {
      if (isColonIndicator(text, end)) {
        if (stopAtColon) break;
        ambiguous = true;
      } else if (stopAtColon) {
        ambiguous = true;
      }
    }
    end += 1;
  }
  const plain = text.slice(start, end).trim();
  const valid = !ambiguous && !startsWithYamlIndicator(plain);
  return { node: { type: 'scalar', text: plain, offset: start, valid }, end };
}

/**
 * النقطتين دي مؤشر مفتاح/قيمة في flow؟ (بعدها مسافة أو نهاية النص أو فاصل flow.) نقطتين
 * زي دي جوه قيمة عادية معناها إن القيمة بلعت فاصل خريطة ناقص، ونقطتين من غير مسافة جوه
 * مفتاح عادي حدّها مش واضح، فالاتنين بيتقفلوا (fail closed).
 *
 * @param {string} text النص
 * @param {number} index مكان النقطتين
 * @returns {boolean}
 */
function isColonIndicator(text, index) {
  const next = text[index + 1];
  return next === undefined || /[\s,\][{}]/.test(next);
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
