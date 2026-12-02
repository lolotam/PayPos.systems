// فحص المسافات الغامضة في ملفات workflows (#615، #1411): فواصل السطور اللي مش LF أو CRLF،
// وTab في المسافة البادئة البنيوية. محتوى block scalar الحرفي (`run: |`) مش بنية YAML،
// فالـTab جواه مقبول، بس عند مسافة المحتوى بالظبط وبعدها.
import { indentOf, stripYamlComment } from './macos-guard-yaml.mjs';

/**
 * رأس block scalar حقيقي: `[- ]* [مفتاح:] [&anchor] [!tag] (|أو>) [chomping/رقم إزاحة]`.
 * اللاحقة اللي في آخر قيمة عادية (`run: echo - |`) مش رأس، لأن القيمة قبل المؤشر مش anchor
 * ولا tag. المجموعات: 1 المسافة، 2 شرطات القوائم، 3 المفتاح، 4 `|` أو `>`، 5 و7 chomping،
 * 6 رقم الإزاحة.
 */
const BLOCK_HEADER =
  /^( *)((?:- +)*)(?:("[^"]*"|'[^']*'|[^\s:'"#&*!|>%@`?-][^:]*?) *: +)?(?:(?:&\S+|!\S*) +)*([|>])([+-]?)([1-9]?)([+-]?) *$/;

/**
 * بيحلل سطر لو هو رأس block scalar: بيرجع مسافة الأب (اللي لازم المحتوى يبقى أعمق منها)
 * ورقم الإزاحة الصريح لو موجود.
 *
 * @param {string} raw السطر كما هو
 * @returns {{ parentIndent: number, explicit: number | null } | null} الرأس، أو null
 */
function parseBlockHeader(raw) {
  const match = BLOCK_HEADER.exec(stripYamlComment(raw).trimEnd());
  if (match === null) return null;
  const [, spaces, dashes, key, , chompBefore, digit, chompAfter] = match;
  if (chompBefore !== '' && chompAfter !== '') return null;
  if (key === undefined && dashes === '') return null;
  const dashColumn = spaces.length + dashes.trimEnd().length - 1;
  const parentIndent = key === undefined ? dashColumn : spaces.length + dashes.length;
  return { parentIndent, explicit: digit === '' ? null : Number(digit) };
}

/**
 * أول سطر فيه Tab في المسافة البادئة البنيوية. محتوى block scalar بيبدأ عند مسافته
 * الصريحة (رقم الإزاحة) أو عند مسافة أول سطر محتوى أعمق من الأب؛ السطور اللي مسافتها
 * أقل من كده بتنهي الـscalar وبترجع تتفحص كبنية، فTab عندها بيتقفل.
 *
 * @param {string[]} rawLines سطور الملف
 * @returns {number} رقم السطر (من 1)، أو -1 لما مفيش
 */
export function findTabIndentedLine(rawLines) {
  let block = null;
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index];
    const indent = indentOf(raw);
    if (block !== null) {
      if (raw.trim() === '') continue;
      if (block.contentIndent === null && indent > block.parentIndent) {
        block.contentIndent = indent;
      }
      if (block.contentIndent !== null && indent >= block.contentIndent) continue;
      block = null;
    }
    if (raw[indent] === '\t') return index + 1;
    const header = parseBlockHeader(raw);
    if (header !== null) {
      const { parentIndent, explicit } = header;
      block = { parentIndent, contentIndent: explicit === null ? null : parentIndent + explicit };
    }
  }
  return -1;
}

/**
 * فواصل سطور مش LF أو CRLF (CR لوحده، أو NEL أو U+2028 أو U+2029) وTab في المسافة
 * البادئة البنيوية: YAML parsers مختلفة بتفهمها بشكل مختلف عن الفاحص، فالملف كله بيتقفل.
 *
 * @param {string} filename اسم الملف للتقرير
 * @param {string} content نص ملف YAML
 * @returns {{ filename: string, lineNumber: number, line: string, reason: string } | null}
 */
export function findAmbiguousWhitespace(filename, content) {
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
