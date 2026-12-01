// فاحص قيمة `runs-on` (#615، #1395): اختيار الـ runner بأي شكل (سطر واحد، قائمة block،
// block scalar، قائمة flow، قيمة جوه خريطة flow). كل توكن لازم يكون label بسيط معروف الشكل؛
// أي شكل تاني مش مفهوم (هروب، alias، tag، block scalar جوه عنصر، تداخل) بيتقفل (fail
// closed) بدل ما يعدّي من غير ما يتحسب.
import {
  decodeYamlText,
  isContent,
  isSequenceItem,
  mergeValueText,
  nextContentIndex,
  parseFlowValue,
  splitKey,
} from './macos-guard-yaml.mjs';

/** label بسيط: حرف أو رقم ثم حروف وأرقام ونقط وشرطات وunderscore، زي labels الـ runners. */
const LABEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * إعدادات الـ runner المعتمدة: GitHub-hosted على Linux أو Windows بس، وكل label معاه image
 * الـ hosted اللي بيمثله.
 *
 * اسم label لوحده مش دليل على نظام التشغيل: label زي `self-hosted` أو أي اسم يختاره
 * المشرف ممكن يمثّل جهاز macOS، والـ guard بيعدّ تشغيلات `mobile.yml` بس — فشغانة
 * macOS بره منه ما بتتقرأش ولا تتحسب. فالفاحص بيقبل بس الأسماء المعتمدة دي: أي label
 * تاني (self-hosted، أو runner أكبر، أو اسم مجهول) بيتقفل (fail closed) لحد ما يبقى
 * فيه سياق صريح له (#1411).
 *
 * قائمة labels في `runs-on` لازم يستوفيها runner واحد، فكل labels القائمة لازم تتحل لنفس الـ
 * image: `ubuntu-latest` اسم تاني لـ `ubuntu-24.04` و`windows-latest` لـ `windows-2025`
 * (الوضع في 2026-12-01؛ لو GitHub حرّكت الاسم المستعار، تحديث الجدول ده هو التغيير
 * الوحيد المطلوب)، لكن `ubuntu-24.04` مع `ubuntu-22.04` ما يستوفيهمش runner (#1434).
 */
const SUPPORTED_RUNNER_IMAGES = new Map([
  ['ubuntu-latest', 'ubuntu-24.04'],
  ['ubuntu-24.04', 'ubuntu-24.04'],
  ['ubuntu-22.04', 'ubuntu-22.04'],
  ['windows-latest', 'windows-2025'],
  ['windows-2025', 'windows-2025'],
  ['windows-2022', 'windows-2022'],
]);

/**
 * ملاحظة على سطر في الملف.
 *
 * @param {{ filename: string, lines: object[] }} context الملف وسطوره
 * @param {number} lineIndex رقم السطر في المصفوفة
 * @param {string} reason السبب
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }}
 */
export function finding(context, lineIndex, reason) {
  const { filename, lines } = context;
  return { filename, lineNumber: lines[lineIndex].line, line: lines[lineIndex].raw, reason };
}

/**
 * ملاحظة «الفاحص مش قادر يقرا الشكل ده» (fail closed).
 *
 * @param {{ filename: string, lines: object[] }} context الملف وسطوره
 * @param {number} lineIndex رقم السطر في المصفوفة
 * @param {string} what اللي مش مقروء (runner selector أو job أو key)
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string }}
 */
export function unreadable(context, lineIndex, what) {
  const { filename, lines } = context;
  return finding(
    context,
    lineIndex,
    `${filename}:${lines[lineIndex].line} has a ${what} the guard cannot read`,
  );
}

/**
 * توكنز اختيار الـ runner من قيمة واحدة: قيمة عادية أو قائمة flow. أي شكل تاني (خريطة
 * flow، قيمة ناقصة أو فاضية، مؤشر YAML، هروب) مش مفهوم، فالفاحص بيرفضه بدل ما يعدّيه.
 *
 * @param {string} text نص القيمة
 * @returns {{ tokens: string[], understood: boolean }}
 */
function runnerTokens(text) {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed.startsWith('{')) return { tokens: [], understood: false };
  if (!trimmed.startsWith('[')) {
    const decoded = decodeYamlText(trimmed).text;
    return decoded === null
      ? { tokens: [], understood: false }
      : { tokens: [decoded], understood: true };
  }
  const parsed = parseFlowValue(trimmed, 0);
  if (!parsed.complete || parsed.node.type !== 'seq') return { tokens: [], understood: false };
  if (trimmed.slice(parsed.end).trim() !== '') return { tokens: [], understood: false };
  const tokens = [];
  for (const element of parsed.node.items) {
    if (element.type !== 'scalar' || !element.valid) return { tokens: [], understood: false };
    tokens.push(element.text);
  }
  return { tokens, understood: true };
}

/**
 * الفحوصات على توكنز اختيار الـ runner: macOS أو تعبير ديناميكي بيتقفل، وأي توكن مش
 * label بسيط معروف الشكل بيتقفل كمان، وأي label مش في الإعدادات المعتمدة بيتقفل: هو
 * مش دليل على نظام تشغيل معروف (#1411).
 *
 * @param {object} context الملف وسطوره
 * @param {string[]} tokens التوكنز
 * @param {boolean} understood هل القيمة اتفهمت
 * @param {number} lineIndex سطر الملاحظة
 * @returns {object[]} الملاحظات
 */
function checkRunnerTokens(context, tokens, understood, lineIndex) {
  if (!understood || tokens.length === 0) {
    return [unreadable(context, lineIndex, 'runner selector')];
  }
  const { filename, lines } = context;
  const findings = [];
  for (const token of tokens) {
    if (/macos/i.test(token) || token.includes('${{')) {
      findings.push(
        finding(
          context,
          lineIndex,
          `${filename}:${lines[lineIndex].line} uses a macOS or dynamic runs-on outside mobile.yml`,
        ),
      );
    } else if (!LABEL_PATTERN.test(token)) {
      findings.push(unreadable(context, lineIndex, 'runner selector'));
    } else if (!SUPPORTED_RUNNER_IMAGES.has(token)) {
      findings.push(
        finding(
          context,
          lineIndex,
          `${filename}:${lines[lineIndex].line} selects the runner '${token}', which is not a supported runner configuration; only the approved GitHub-hosted labels are allowed`,
        ),
      );
    }
  }
  if (findings.length === 0) findings.push(...checkLabelCompatibility(context, tokens, lineIndex));
  return findings;
}

/** عائلة نظام التشغيل من اسم label معتمد (`ubuntu-24.04` → `ubuntu`). */
function osFamily(label) {
  return label.split('-')[0];
}

/**
 * labels القائمة الواحدة لازم يستوفيها runner hosted واحد: نظام تشغيل واحد وimage واحد.
 *
 * @param {object} context الملف وسطوره
 * @param {string[]} tokens labels معتمدة (اتفحصت قبل كده)
 * @param {number} lineIndex سطر الملاحظة
 * @returns {object[]} الملاحظات
 */
function checkLabelCompatibility(context, tokens, lineIndex) {
  const { filename, lines } = context;
  const where = `${filename}:${lines[lineIndex].line}`;
  if (new Set(tokens.map(osFamily)).size > 1) {
    return [
      finding(
        context,
        lineIndex,
        `${where} combines runner labels of different operating systems, which no GitHub-hosted runner satisfies`,
      ),
    ];
  }
  if (new Set(tokens.map((token) => SUPPORTED_RUNNER_IMAGES.get(token))).size > 1) {
    return [
      finding(
        context,
        lineIndex,
        `${where} combines runner labels of different hosted image versions, which no GitHub-hosted runner satisfies`,
      ),
    ];
  }
  return [];
}

/**
 * قيمة `runs-on` جوه خريطة flow الشغلانة: قيمة عادية أو قائمة من قيم عادية. أي عنصر
 * متداخل أو خريطة أو قيمة ناقصة مش مفهوم، فبيتقفل.
 *
 * @param {object} context الملف وسطوره
 * @param {number} lineIndex سطر الشغلانة
 * @param {object | null} node قيمة `runs-on`
 * @returns {object[]} الملاحظات
 */
export function scanFlowRunner(context, lineIndex, node) {
  if (node === null || node.type === 'map') return checkRunnerTokens(context, [], false, lineIndex);
  const elements = node.type === 'seq' ? node.items : [node];
  const understood = elements.every((element) => element.type === 'scalar' && element.valid);
  const tokens = understood ? elements.map((element) => element.text) : [];
  return checkRunnerTokens(context, tokens, understood, lineIndex);
}

/** قيمة `runs-on` على سطر تاني: قائمة block أو خريطة (وهي مش اختيار runner مفهوم). */
function scanRunnerEmptyValue(context, index, end, childIndent) {
  const { lines } = context;
  const next = nextContentIndex(lines, index + 1, end);
  if (next !== -1 && isSequenceItem(lines[next].text.trim()) && lines[next].indent >= childIndent) {
    return scanRunnerSequence(context, index, next, end);
  }
  return {
    findings: checkRunnerTokens(context, [], false, next === -1 ? index : next),
    next: index + 1,
  };
}

/**
 * قائمة block تحت `runs-on`: عناصرها بنفس المسافة، ومزاحة أو على نفس مسافة المفتاح. السطور
 * الفاضية وسطور التعليق جوه القائمة مش بتقفلها، وأي سطر أعمق من العنصر (قيمة متعددة
 * السطور أو خريطة متداخلة) مش مفهوم فبيتقفل.
 */
function scanRunnerSequence(context, keyIndex, start, end) {
  const { lines } = context;
  const itemIndent = lines[start].indent;
  const tokens = [];
  let understood = true;
  let index = start;
  while (index < end && understood) {
    const entry = lines[index];
    if (isContent(entry)) {
      if (entry.indent > itemIndent) understood = false;
      else if (entry.indent !== itemIndent || !isSequenceItem(entry.text.trim())) break;
      else {
        const item = entry.text.trim().slice(1).trimStart();
        if (item.startsWith('[')) {
          return { findings: [unreadable(context, index, 'nested runner list')], next: index + 1 };
        }
        const value = runnerTokens(item);
        understood = value.understood;
        tokens.push(...value.tokens);
      }
    }
    index += 1;
  }
  return {
    findings: checkRunnerTokens(context, tokens, understood, keyIndex),
    next: index,
  };
}

/**
 * block scalar تحت `runs-on`: مقفول دايمًا. مؤشرات الـ chomping والـ folding (`|-` و`>+`
 * وغيرها) بتغيّر القيمة اللي GitHub بيقراها، والفاحص مش بيحاكيها، فمفيش شكل منها بيتحسب
 * اختيار runner مفهوم. سطور محتواه بتتخطى عشان ما تتقراش كمفاتيح.
 */
function scanRunnerScalarBlock(context, index, end, childIndent) {
  const { lines } = context;
  let cursor = index + 1;
  while (cursor < end && (!isContent(lines[cursor]) || lines[cursor].indent > childIndent)) {
    cursor += 1;
  }
  return { findings: checkRunnerTokens(context, [], false, index), next: cursor };
}

/**
 * فاحص قيمة `runs-on` جوه جسم الشغلانة (الشكل block): سطر واحد، أو قائمة block (مزاحة أو
 * على نفس المسافة)، أو block scalar. الإزاحة بتتحسب من المسافة البادئة بس، فالمسافات
 * اللي بعد القيمة أو قبل التعليق ما بتحرّكش بداية القيمة.
 *
 * @param {object} context الملف وسطوره
 * @param {number} index سطر `runs-on`
 * @param {number} end آخر سطر جوه جسم الشغلانة
 * @param {number} childIndent مسافة المفاتيح المباشرة للشغلانة
 * @returns {{ findings: object[], next: number }} الملاحظات وأول سطر بعد القيمة
 */
export function scanRunnerBlock(context, index, end, childIndent) {
  const { lines } = context;
  const entry = lines[index];
  const trimmed = entry.text.trim();
  const parsed = splitKey(trimmed);
  const rest = parsed.rest.trim();
  if (rest === '') return scanRunnerEmptyValue(context, index, end, childIndent);
  if (rest.startsWith('|') || rest.startsWith('>')) {
    return scanRunnerScalarBlock(context, index, end, childIndent);
  }
  const leading = entry.text.length - entry.text.trimStart().length;
  const merged = mergeValueText(lines, index, leading + parsed.valueStart, end);
  const after = nextContentIndex(lines, merged.end, end);
  const continued = after !== -1 && lines[after].indent > childIndent;
  const value = continued ? { tokens: [], understood: false } : runnerTokens(merged.text);
  return {
    findings: checkRunnerTokens(context, value.tokens, value.understood, index),
    next: merged.end,
  };
}
