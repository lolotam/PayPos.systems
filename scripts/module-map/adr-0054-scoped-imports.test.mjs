// node --test "scripts/module-map/*.test.mjs" — #765 (T-6): compare the imports of the documented ADR-0054 §4.1 files
// against the exhaustive allowlist without modifying general lint rules.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const ADR_PATH = join(
  ROOT,
  'docs/adr/0054-commissions-engine-package-recovery-flags-and-read-path.md',
);
const MODULE_PREFIX = 'apps/api/src/modules/commissions/';

/** الطبقات اللي §4.1 بتمسّها: أي ملف جواها بيتفحص، سواء كان مسجّل في الجدول أو لأ. */
const APPLICABLE_LAYERS = ['ports', 'use-cases', 'queries', 'persistence', 'http'];

/**
 * الصلاحيات اللي ADR-0054 §4.1 منحها لملف بعينه: كل سطر بيقول الطبقة والحزمة والاستيراد اللي أي ملف تاني
 * في نفس الطبقة بيترفضه. دي أزواج سالبة: الفحص العادي بيمرّ على كل الملفات، والضابط السالب بيثبت إن
 * الإذن محدد بالملف مش عام في الطبقة.
 */
const SCOPED_PERMISSIONS = [
  { layer: 'ports', pkg: '@pospay/db', source: "import type { Tx } from '@pospay/db';\n" },
  {
    layer: 'ports',
    pkg: '@pospay/contracts',
    source: "import type { SomeDto } from '@pospay/contracts';\n",
  },
  {
    layer: 'use-cases',
    pkg: '@pospay/i18n',
    source: "import { localDate } from '@pospay/i18n';\n",
  },
  { layer: 'queries', pkg: 'zod', source: "import { z } from 'zod';\n" },
  {
    layer: 'persistence',
    pkg: '@pospay/contracts',
    source: "import { someSchema } from '@pospay/contracts';\n",
  },
  {
    layer: 'http',
    pkg: '@pospay/db',
    source: "import type { TenantWrappers } from '@pospay/db';\n",
  },
];

/**
 * خط الأساس الضيّق لملفات §4.1: الحزم اللي طبقتها بتسمح بيها جنب الاستيراد المحدود.
 * القاعدة دي زي ما هي: تضييقها أو توسيعها تغيير في صلاحيات موثّقة.
 */
const BASE_PACKAGE_RULES = {
  ports: new Map([
    ['@pospay/domain', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
  ]),
  'use-cases': new Map([
    ['@pospay/domain', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
    ['@pospay/contracts', { typeOnly: true }],
  ]),
  queries: new Map([
    ['@pospay/db', { typeOnly: false }],
    ['@pospay/contracts', { typeOnly: false }],
  ]),
  persistence: new Map([
    ['@pospay/db', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
    ['drizzle-orm', { typeOnly: false }],
  ]),
  http: new Map([
    ['@pospay/contracts', { typeOnly: false }],
    ['@nestjs/common', { typeOnly: false }],
    ['fastify', { typeOnly: true }],
  ]),
};

/**
 * خط أساس الطبقة: الحزم اللي ملف في الطبقة دي يقدر يسميها، حسب مصفوفة المعمارية (CLAUDE.architecture.md §3.1
 * وصفوف الإضافة بتاعتها) وADR-0054 §1. الغرض مناه إن الفحص يغطي ملفات الطبقة كلها — حتى اللي مش في
 * جدول §4.1 — من غير ما يدي صلاحية لملف واحد ما تسمّيهوش وثيقة.
 *
 * المدخلات دي بتوثّق اللي الطبقات بتستخدمه دلوقتي تحت المصفوفة، فأي حزمة برّاها بتترفض في ملف جديد.
 *
 * الاستثناء المحدود بملف (§4.1) بيفضل فوق ده: الملف المسموح له ياخد من حزمته المحددة الأسماء المكتوبة
 * بس، والأسماء التانية بتترفض حتى لو الطبقة كلها بتسمح بالحزمة. والصلاحيات دي مش عمومية: الحزم اللي
 * ADR-0054 §4.1 منحها لملف بعينه (أنواع DTO و`Tx` في ports، و`localDate` في use-cases، وZod في queries،
 * وعقود الرد في persistence، و`TenantWrappers` في http) مش في الخط الأساس ده، فالملف التاني في نفس
 * الطبقة بيترفض.
 *
 * `@pospay/contracts` في طبقة use-cases نوع بس: أنواع العقد ما بيشتغلش وقت التشغيل، فأي اسم runtime
 * (دالة أو ثابت) منها محتاج استثناء محدود بملف: الحزمة والرمز ونوع الاستيراد بالظبط. وأي اسم تاني من
 * نفس الحزمة بيرجع لخط الأساس، فاستثناء قيمة واحدة مش بيفتح الباب لباقي الحزمة.
 */
const LAYER_BASELINE = {
  ports: new Map([
    ['@pospay/domain', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
    ['@pospay/commissions-posting', { typeOnly: false }],
  ]),
  'use-cases': new Map([
    ['@pospay/domain', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
    ['@pospay/commissions-posting', { typeOnly: false }],
    ['@pospay/contracts', { typeOnly: true }],
  ]),
  queries: new Map([
    ['@pospay/db', { typeOnly: false }],
    ['@pospay/contracts', { typeOnly: false }],
    ['drizzle-orm', { typeOnly: false }],
  ]),
  persistence: new Map([
    ['@pospay/db', { typeOnly: false }],
    ['@pospay/domain', { typeOnly: false }],
    ['@pospay/commissions-engine', { typeOnly: false }],
    ['@pospay/commissions-posting', { typeOnly: false }],
    ['drizzle-orm', { typeOnly: false }],
    ['node:crypto', { typeOnly: false }],
  ]),
  http: new Map([
    ['@pospay/contracts', { typeOnly: false }],
    ['@nestjs/common', { typeOnly: false }],
    ['fastify', { typeOnly: true }],
  ]),
};

/**
 * يبني استثناء ملف واحد: الحزمة والأسماء المسموحة ونوع الاستيراد.
 *
 * @param {string} pkg الحزمة
 * @param {string[]} names الأسماء المسموحة بالظبط
 * @param {boolean} typeOnly true لو الاستيراد نوع بس
 * @returns {{pkg: string, names: Set<string>, typeOnly: boolean}} الاستثناء
 */
function allow(pkg, names, typeOnly) {
  return { pkg, names: new Set(names), typeOnly };
}

// دَين قائم على main، مش ترخيص معماري. القائمة مؤقتة ومقفولة على الملف والحزمة والرمز ونوع الاستيراد.
// احذف المدخل لما الملف أو الاستخدام يختفي. توفيق القائمة مع ADR-0054 §4.1 متسجّل في #1423.
// PP-288 (2026-11-30) وثّق مدخلات القائمة دي كلها في جدول ADR-0054 §4.1، فالقائمة فاضية دلوقتي؛
// الخط الأساس بيفضل موجود عشان أي إذن مؤقت جديد يتقارن بأساس الـ Git وما يكبرش.
const PRE_EXISTING_FILE_ALLOWANCES = new Map([]);

/**
 * parses the §4.1 table: every row names a file, a package and the symbols it may take from it. The
 * type-only rule is per symbol: the row says "type-only" for all of them, or a single symbol says "its
 * `X` type", so a mixed schema/DTO row keeps the schema a value and the DTO a type.
 *
 * @param {string} markdown the ADR text
 * @returns {Array<{file: string, pkg: string, names: Set<string>, typeOnly: Map<string, boolean>}>} the rows
 */
function parseAdrScopedTable(markdown) {
  const section =
    /### 4\.1[\s\S]*?\| File \| Additional permitted import \|[\r\n]+\| --- \| --- \|([\s\S]*?)\r?\n\r?\n/.exec(
      markdown,
    );
  assert.ok(section, 'ADR-0054 §4.1 table not found');
  const rows = [];
  for (const line of section[1].trim().split(/\r?\n/)) {
    const match = /^\|\s*`([^`]+)`\s*\|\s*(.+?)\s*\|$/.exec(line.trim());
    assert.ok(match, `Unparseable ADR-0054 §4.1 row: ${line}`);
    const [, file, spec] = match;
    const fromMatch = /^(.*?\bfrom\s+`([^`]+)`)([\s\S]*)$/.exec(spec);
    assert.ok(fromMatch, `Missing "from \`pkg\`" in ADR-0054 §4.1 row for ${file}: ${spec}`);
    const [, beforeFrom, pkg, afterFrom] = fromMatch;
    const listed = beforeFrom.slice(0, beforeFrom.lastIndexOf(' from '));
    const symbols = [...listed.matchAll(/`([^`]+)`/g)];
    assert.ok(symbols.length > 0, `No permitted symbols listed in ADR-0054 §4.1 row for ${file}`);
    const rowTypeOnly = /\btype-only\b/.test(afterFrom);
    const typeOnly = new Map();
    symbols.forEach((symbol, index) => {
      const after = symbol.index + symbol[0].length;
      const until = index + 1 < symbols.length ? symbols[index + 1].index : listed.length;
      typeOnly.set(symbol[1], rowTypeOnly || /\btype\b/.test(listed.slice(after, until)));
    });
    rows.push({
      file,
      pkg,
      names: new Set(symbols.map((symbol) => symbol[1])),
      typeOnly,
    });
  }
  return rows;
}

/**
 * @param {string} file the file path inside the module
 * @returns {string} the layer of the file
 */
function layerOf(file) {
  const layer = file.split('/')[0];
  assert.ok(layer in BASE_PACKAGE_RULES, `Unexpected layer in ${file}`);
  return layer;
}

/**
 * the script kind of a file, read from its extension: TSX parses JSX, the rest parse as TypeScript.
 *
 * @param {string} filePath the file path
 * @returns {ts.ScriptKind} the script kind
 */
function scriptKindOf(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.TS;
}

/**
 * collects the package references of a file: an import, a re-export, an import type or a dynamic
 * form. An empty named import or an empty re-export binds nothing, and it still names its package, so
 * it is collected as a no-binding reference instead of disappearing from the count.
 *
 * @param {string} filePath the file path
 * @param {string} sourceText the file content
 * @returns {Array<{specifier: string, name: string, isTypeOnly: boolean, isDynamic: boolean}>} the references
 */
function collectPackageImports(filePath, sourceText) {
  const sf = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(filePath),
  );
  const refs = [];
  const push = (specifier, name, isTypeOnly, isDynamic = false) => {
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) {
      refs.push({ specifier, name, isTypeOnly, isDynamic });
    }
  };
  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (!clause) push(spec, '*side-effect*', false);
      else {
        const clauseType = Boolean(clause.isTypeOnly);
        if (clause.name) push(spec, 'default', clauseType);
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) push(spec, '*', clauseType);
        else if (bindings && ts.isNamedImports(bindings)) {
          if (bindings.elements.length === 0) push(spec, '*no-binding*', clauseType);
          for (const el of bindings.elements) {
            push(spec, (el.propertyName ?? el.name).text, clauseType || el.isTypeOnly);
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const spec = node.moduleSpecifier.text;
      if (!node.exportClause || ts.isNamespaceExport(node.exportClause))
        push(spec, '*', node.isTypeOnly);
      else {
        if (node.exportClause.elements.length === 0) push(spec, '*no-binding*', node.isTypeOnly);
        for (const el of node.exportClause.elements) {
          push(spec, (el.propertyName ?? el.name).text, node.isTypeOnly || el.isTypeOnly);
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const expr = node.moduleReference.expression;
      push(
        ts.isStringLiteral(expr) ? expr.text : '*computed*',
        '*',
        Boolean(node.isTypeOnly),
        true,
      );
    } else if (ts.isImportTypeNode(node)) {
      const lit =
        ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)
          ? node.argument.literal.text
          : '*computed*';
      const name = node.qualifier && ts.isIdentifier(node.qualifier) ? node.qualifier.text : '*';
      push(lit, name, true);
    } else if (ts.isCallExpression(node)) {
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isReq = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynImport || isReq) {
        const arg = node.arguments[0];
        push(arg && ts.isStringLiteral(arg) ? arg.text : '*computed*', '*', false, true);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return refs;
}

/**
 * checks one reference against the file-scoped exception of ADR-0054 §4.1: the scoped package answers
 * to the documented symbols only, and every symbol keeps its documented type-only-ness.
 *
 * @param {string} file the file path
 * @param {{specifier: string, name: string, isTypeOnly: boolean, isDynamic: boolean}} ref the reference
 * @param {{pkg: string, names: Set<string>, typeOnly: Map<string, boolean>}} scoped the row
 * @param {Set<string>} seen the documented symbols the file already takes
 * @returns {string[] | null} the errors, or null when the reference is allowed
 */
function checkScopedRef(file, ref, scoped, seen) {
  if (ref.isDynamic || ref.name === '*' || ref.name === 'default' || ref.name === '*side-effect*') {
    return [
      `${file}: scoped import ${ref.specifier} (${ref.name}) must use explicit named imports`,
    ];
  }
  if (ref.name === '*no-binding*') {
    return [
      `${file}: scoped import ${ref.specifier} binds no symbol; ADR-0054 §4.1 names the permitted symbols`,
    ];
  }
  if (!scoped.names.has(ref.name)) {
    return [
      `${file}: unlisted import ${ref.name} from ${ref.specifier} outside ADR-0054 §4.1 (${[...scoped.names].join(', ')} from ${scoped.pkg})`,
    ];
  }
  seen.add(ref.name);
  const mustBeTypeOnly = scoped.typeOnly.get(ref.name) === true;
  if (mustBeTypeOnly && !ref.isTypeOnly) {
    return [`${file}: ${ref.name} from ${scoped.pkg} must be type-only per ADR-0054 §4.1`];
  }
  if (!mustBeTypeOnly && ref.isTypeOnly) {
    return [`${file}: ${ref.name} from ${scoped.pkg} must be a value import per ADR-0054 §4.1`];
  }
  return null;
}

/**
 * checks one reference against a file-scoped allowance: the symbol is listed, and it keeps its documented
 * import kind (type-only or value).
 *
 * @param {string} file the file path
 * @param {{specifier: string, name: string, isTypeOnly: boolean, isDynamic: boolean}} ref the reference
 * @param {{pkg: string, names: Set<string>, typeOnly: boolean}} allowance the allowance
 * @returns {string[] | null} the errors, or null when the reference is allowed
 */
function checkAllowedRef(file, ref, allowance) {
  if (allowance.typeOnly && !ref.isTypeOnly) {
    return [`${file}: ${ref.name} from ${allowance.pkg} must be type-only in ${file}`];
  }
  if (!allowance.typeOnly && ref.isTypeOnly) {
    return [`${file}: ${ref.name} from ${allowance.pkg} must be a value import in ${file}`];
  }
  return null;
}

/**
 * the scoped rows of one file: a file that names two packages has one row per package, and a caller
 * that has one row may pass it alone.
 *
 * @param {object | Array<object> | undefined} rule the row, the rows or nothing
 * @returns {Array<object>} the rows
 */
function scopedRowsOf(rule) {
  if (rule === undefined) return [];
  return Array.isArray(rule) ? rule : [rule];
}

/**
 * checks the package references of a file against a baseline and, when the file has one, against its
 * file-scoped exception of ADR-0054 §4.1 or against its narrow pre-existing allowance.
 *
 * A file-scoped allowance names the symbols it opens, not the package: a symbol it does not name falls
 * back to the layer baseline, so one granted value never opens the rest of the package.
 *
 * @param {string} file the file path
 * @param {string} sourceText the file content
 * @param {Map<string, {typeOnly: boolean}>} baseline the packages the layer may name
 * @param {object | Array<object> | undefined} scoped the rows the file may name, one per package
 * @param {Array<{pkg: string, names: Set<string>, typeOnly: boolean}>} allowances the file allowances
 * @returns {string[]} the errors
 */
function checkImports(file, sourceText, baseline, scoped, allowances) {
  const errors = [];
  const scopedRows = scopedRowsOf(scoped);
  const seen = new Map(scopedRows.map((row) => [row, new Set()]));
  const seenAllowances = new Map(allowances.map((entry) => [entry, new Set()]));
  for (const ref of collectPackageImports(file, sourceText)) {
    const scopedRow = scopedRows.find((row) => row.pkg === ref.specifier);
    if (scopedRow !== undefined) {
      const scopedErrors = checkScopedRef(file, ref, scopedRow, seen.get(scopedRow));
      if (scopedErrors !== null) errors.push(...scopedErrors);
      continue;
    }
    const allowance = allowances.find((entry) => entry.pkg === ref.specifier);
    if (allowance !== undefined && allowance.names.has(ref.name)) {
      const allowanceErrors = checkAllowedRef(file, ref, allowance);
      if (allowanceErrors === null) seenAllowances.get(allowance).add(ref.name);
      else errors.push(...allowanceErrors);
      continue;
    }
    const allowed = baseline.get(ref.specifier);
    if (allowed === undefined) {
      errors.push(
        allowance !== undefined
          ? `${file}: unlisted import ${ref.name} from ${ref.specifier} outside the ${layerOf(file)} file allowance`
          : `${file}: unlisted import ${ref.name} from ${ref.specifier} outside the ${layerOf(file)} baseline`,
      );
      continue;
    }
    if (allowed.typeOnly && !ref.isTypeOnly) {
      errors.push(
        `${file}: base import ${ref.name} from ${ref.specifier} in ${layerOf(file)}/ must be type-only`,
      );
    }
  }
  for (const row of scopedRows) {
    for (const name of row.names) {
      if (!seen.get(row).has(name)) {
        errors.push(`${file}: missing documented ADR-0054 §4.1 import ${name} from ${row.pkg}`);
      }
    }
  }
  for (const allowance of allowances) {
    for (const name of allowance.names) {
      if (!seenAllowances.get(allowance).has(name)) {
        errors.push(`${file}: remove stale baseline symbol ${name} from ${allowance.pkg}`);
      }
    }
  }
  return errors;
}

/**
 * checks a §4.1 file against the narrow baseline of its layer and against its file-scoped exception.
 *
 * @param {string} file the file path
 * @param {string} sourceText the file content
 * @param {object | Array<object>} rule the rows the file may name, one per package
 * @returns {string[]} the errors
 */
export function validateAdrScopedImports(file, sourceText, rule) {
  return checkImports(file, sourceText, BASE_PACKAGE_RULES[layerOf(file)], rule, []);
}

/**
 * checks any file of an applicable layer against the baseline of the layer and, when the file has one,
 * against its file-scoped exception of ADR-0054 §4.1 or its narrow pre-existing allowance.
 *
 * @param {string} file the file path
 * @param {string} sourceText the file content
 * @param {object | Array<object> | undefined} rule the rows the file may name, one per package
 * @returns {string[]} the errors
 */
export function validateLayerImports(file, sourceText, rule) {
  const allowances = PRE_EXISTING_FILE_ALLOWANCES.get(file) ?? [];
  return checkImports(file, sourceText, LAYER_BASELINE[layerOf(file)], rule, allowances);
}

/** امتدادات المصدر اللي الفحص بيمسحها: TypeScript وTSX ووحدات TS بصيغتيهن. */
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts']);

/** مسار اختبار: ملف اختبار أو مجلد اختبار — الفحص بيقول عن كود الطبقة مش عن اختباراتها. */
const TEST_FILE = /\.(spec|test)\.[cm]?tsx?$/;

/**
 * lists the production files of a layer: the recursive walk of the layer folder, without the specs and
 * without the test folders, because the rule is about the code of the layer and not about its tests.
 *
 * @param {string} layer the layer folder
 * @returns {string[]} the file paths, relative to the module folder
 */
export function layerFiles(layer) {
  const files = [];
  const walk = (folder, prefix) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') continue;
        walk(path, relative);
      } else {
        const extension = relative.slice(relative.lastIndexOf('.'));
        if (!SOURCE_EXTENSIONS.has(extension)) continue;
        if (TEST_FILE.test(relative)) continue;
        files.push(relative);
      }
    }
  };
  walk(join(ROOT, MODULE_PREFIX, layer), layer);
  return files;
}

/**
 * groups the §4.1 rows by file: a file that names two packages has one row per package, and every row
 * is checked on its own against the file.
 *
 * @param {Array<{file: string}>} rows the parsed rows
 * @returns {Map<string, Array<object>>} the rows of each file
 */
function groupRowsByFile(rows) {
  const byFile = new Map();
  for (const row of rows) {
    const fileRows = byFile.get(row.file) ?? [];
    fileRows.push(row);
    byFile.set(row.file, fileRows);
  }
  return byFile;
}

describe('ADR-0054 §4.1 exact scoped-import inventory (#765, PP-288)', () => {
  const rows = parseAdrScopedTable(readFileSync(ADR_PATH, 'utf8'));
  const byFile = groupRowsByFile(rows);

  it('lists every documented ADR-0054 §4.1 file and matches its exact imports', () => {
    assert.equal(rows.length, 34);
    assert.equal(byFile.size, 32);
    for (const [file, fileRows] of byFile) {
      const sourceText = readFileSync(join(ROOT, MODULE_PREFIX, file), 'utf8');
      assert.deepEqual(validateAdrScopedImports(file, sourceText, fileRows), []);
    }
  });

  it('keeps the runtime values of @pospay/contracts out of the three use cases PP-288 moved', () => {
    const useCases = [
      'use-cases/mark-statement-paid/mark-statement-paid.usecase.ts',
      'use-cases/request-statement-export/request-statement-export.usecase.ts',
      'use-cases/collect-statement-export/collect-statement-export.usecase.ts',
    ];
    for (const file of useCases) {
      const sourceText = readFileSync(join(ROOT, MODULE_PREFIX, file), 'utf8');
      for (const ref of collectPackageImports(file, sourceText)) {
        if (ref.specifier !== '@pospay/contracts') continue;
        assert.ok(
          ref.isTypeOnly,
          `${file} must not take a runtime value from @pospay/contracts (${ref.name})`,
        );
      }
    }
  });

  it('keeps the packages of one documented file apart: each row allows its own symbols only', () => {
    const staffColumns = byFile.get('ports/staff-columns.port.ts');
    assert.equal(staffColumns.length, 2);
    const granted =
      "import type { StaffColumnCode } from '@pospay/contracts';\nimport type { Tx } from '@pospay/db';\n";
    assert.deepEqual(
      validateAdrScopedImports('ports/staff-columns.port.ts', granted, staffColumns),
      [],
    );
    assert.match(
      validateAdrScopedImports(
        'ports/staff-columns.port.ts',
        `${granted}import type { OtherContract } from '@pospay/contracts';\n`,
        staffColumns,
      ).join('\n'),
      /unlisted import OtherContract from @pospay\/contracts/,
    );
    assert.match(
      validateAdrScopedImports(
        'ports/staff-columns.port.ts',
        `${granted}import type { OtherDatabase } from '@pospay/db';\n`,
        staffColumns,
      ).join('\n'),
      /unlisted import OtherDatabase from @pospay\/db/,
    );
  });

  it('refuses the grouped rows of a documented file on an unlisted sibling of the same layer', () => {
    const errors = validateLayerImports(
      'ports/unlisted-sibling.ts',
      "import type { StaffColumnCode } from '@pospay/contracts';\nimport type { Tx } from '@pospay/db';\n",
      undefined,
    ).join('\n');
    assert.match(
      errors,
      /unlisted import StaffColumnCode from @pospay\/contracts outside the ports baseline/,
    );
    assert.match(errors, /unlisted import Tx from @pospay\/db outside the ports baseline/);
  });

  it('rejects value imports when ADR-0054 §4.1 requires type-only', () => {
    const portRow = rows.find((r) => r.file === 'ports/business-calendar.port.ts');
    const httpRow = rows.find((r) => r.file === 'http/commission-plan-versions.controller.ts');
    const dtoRow = rows.find(
      (r) => r.file === 'ports/commission-plan-version-transactions.port.ts',
    );
    const overrideDtoRow = rows.find(
      (r) => r.file === 'ports/commission-service-override-transactions.port.ts',
    );
    assert.match(
      validateAdrScopedImports(portRow.file, "import { Tx } from '@pospay/db';\n", portRow).join(
        '\n',
      ),
      /must be type-only/,
    );
    assert.match(
      validateAdrScopedImports(
        httpRow.file,
        "import { TenantWrappers } from '@pospay/db';\n",
        httpRow,
      ).join('\n'),
      /must be type-only/,
    );
    assert.match(
      validateAdrScopedImports(
        dtoRow.file,
        "import { CommissionPlanVersion, type CreateCommissionPlanVersionInput } from '@pospay/contracts';\n",
        dtoRow,
      ).join('\n'),
      /must be type-only/,
    );
    assert.match(
      validateAdrScopedImports(
        overrideDtoRow.file,
        "import { CommissionServiceOverride, type CreateCommissionServiceOverrideInput } from '@pospay/contracts';\n",
        overrideDtoRow,
      ).join('\n'),
      /must be type-only/,
    );
  });

  it('keeps the type-only rule per symbol in the two mixed schema/DTO writer rows', () => {
    const planWriter = rows.find((r) => r.file === 'persistence/commission-plan-version-writer.ts');
    const overrideWriter = rows.find(
      (r) => r.file === 'persistence/commission-service-override-writer.ts',
    );
    assert.match(
      validateAdrScopedImports(
        planWriter.file,
        "import { commissionPlanVersion, CommissionPlanVersion } from '@pospay/contracts';\n",
        planWriter,
      ).join('\n'),
      /must be type-only/,
    );
    assert.match(
      validateAdrScopedImports(
        overrideWriter.file,
        "import { commissionServiceOverride, CommissionServiceOverride } from '@pospay/contracts';\n",
        overrideWriter,
      ).join('\n'),
      /must be type-only/,
    );
    assert.deepEqual(
      validateAdrScopedImports(
        planWriter.file,
        "import { commissionPlanVersion, type CommissionPlanVersion } from '@pospay/contracts';\n",
        planWriter,
      ),
      [],
    );
    assert.deepEqual(
      validateAdrScopedImports(
        overrideWriter.file,
        "import { commissionServiceOverride, type CommissionServiceOverride } from '@pospay/contracts';\n",
        overrideWriter,
      ),
      [],
    );
  });

  it('rejects unlisted symbols, unlisted packages, and dynamic/namespace forms', () => {
    const i18nRow = rows.find((r) => r.file === 'use-cases/lock-through-decision.ts');
    const zodRow = rows.find((r) => r.file === 'queries/commission-service-override-cursor.ts');
    const writerRow = rows.find((r) => r.file === 'persistence/commission-plan-version-writer.ts');
    const portRow = rows.find((r) => r.file === 'ports/employee-row-lock.port.ts');
    assert.match(
      validateAdrScopedImports(
        i18nRow.file,
        "import { localDate, formatMoney } from '@pospay/i18n';\n",
        i18nRow,
      ).join('\n'),
      /unlisted import formatMoney/,
    );
    assert.match(
      validateAdrScopedImports(zodRow.file, "import { z, ZodError } from 'zod';\n", zodRow).join(
        '\n',
      ),
      /unlisted import ZodError/,
    );
    assert.match(
      validateAdrScopedImports(
        writerRow.file,
        "import { commissionPlanVersion, commissionServiceOverride, type CommissionPlanVersion } from '@pospay/contracts';\n",
        writerRow,
      ).join('\n'),
      /unlisted import commissionServiceOverride/,
    );
    assert.match(
      validateAdrScopedImports(
        portRow.file,
        "import type { Tx } from '@pospay/db';\nimport 'node:fs';\n",
        portRow,
      ).join('\n'),
      /unlisted import \*side-effect\* from node:fs/,
    );
    assert.match(
      validateAdrScopedImports(
        i18nRow.file,
        "import { localDate } from '@pospay/i18n';\nexport const d = () => import('@pospay/db');\n",
        i18nRow,
      ).join('\n'),
      /unlisted import/,
    );
    assert.match(
      validateAdrScopedImports(
        zodRow.file,
        "const zMod = require('zod');\nexport { zMod };\n",
        zodRow,
      ).join('\n'),
      /explicit named imports/,
    );
  });

  it('counts an empty named import and an empty re-export as package references', () => {
    const zodRow = rows.find((r) => r.file === 'queries/commission-service-override-cursor.ts');
    const i18nRow = rows.find((r) => r.file === 'use-cases/lock-through-decision.ts');
    assert.match(
      validateAdrScopedImports(zodRow.file, "import {} from 'zod';\n", zodRow).join('\n'),
      /binds no symbol/,
    );
    assert.match(
      validateAdrScopedImports(i18nRow.file, "export {} from '@pospay/i18n';\n", i18nRow).join(
        '\n',
      ),
      /binds no symbol/,
    );
    assert.match(
      validateAdrScopedImports(i18nRow.file, "import {} from '@pospay/i18n';\n", i18nRow).join(
        '\n',
      ),
      /missing documented ADR-0054 §4.1 import localDate/,
    );
    assert.match(
      validateAdrScopedImports(
        i18nRow.file,
        "import { localDate } from '@pospay/i18n';\nexport {} from '@pospay/i18n';\n",
        i18nRow,
      ).join('\n'),
      /binds no symbol/,
    );
  });
});

function staleBaselineFiles(files, baselineFiles) {
  return [...baselineFiles].filter((file) => !files.has(file));
}

/**
 * اسم الملف اللي فيه خط الأساس: المسار من جوه المستودع.
 */
const BASELINE_PATH = 'scripts/module-map/adr-0054-scoped-imports.test.mjs';

/** يحوّل كل استيراد إلى مفتاح ثابت يجمع الملف والحزمة والرمز ونوع الاستيراد. */
function allowanceKey(file, pkg, name, typeOnly) {
  return JSON.stringify([file, pkg, name, typeOnly]);
}

/** يقرأ خط الأساس السابق كبيانات من شجرة TypeScript، من غير تنفيذ كود من Git. */
function parseAllowanceBaseline(source) {
  const ast = ts.createSourceFile(BASELINE_PATH, source, ts.ScriptTarget.Latest, true);
  assert.equal(ast.parseDiagnostics.length, 0, 'baseline source has syntax errors');
  const declarations = ast.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations])
    .filter(
      (entry) => ts.isIdentifier(entry.name) && entry.name.text === 'PRE_EXISTING_FILE_ALLOWANCES',
    );
  assert.equal(declarations.length, 1, 'expected one baseline declaration');
  const init = declarations[0].initializer;
  assert.ok(
    init &&
      ts.isNewExpression(init) &&
      ts.isIdentifier(init.expression) &&
      init.expression.text === 'Map' &&
      init.arguments?.length === 1,
    'expected the baseline to be a static Map',
  );
  const entries = init.arguments[0];
  assert.ok(ts.isArrayLiteralExpression(entries), 'expected static baseline entries');
  const keys = new Set();
  for (const entry of entries.elements) {
    assert.ok(ts.isArrayLiteralExpression(entry) && entry.elements.length === 2);
    const [file, imports] = entry.elements;
    assert.ok(ts.isStringLiteral(file) && ts.isArrayLiteralExpression(imports));
    for (const call of imports.elements) {
      assert.ok(
        ts.isCallExpression(call) &&
          ts.isIdentifier(call.expression) &&
          call.expression.text === 'allow' &&
          call.arguments.length === 3,
      );
      const [pkg, names, kind] = call.arguments;
      assert.ok(
        ts.isStringLiteral(pkg) &&
          ts.isArrayLiteralExpression(names) &&
          (kind.kind === ts.SyntaxKind.TrueKeyword || kind.kind === ts.SyntaxKind.FalseKeyword),
      );
      for (const name of names.elements) {
        assert.ok(ts.isStringLiteral(name), 'expected a static baseline symbol');
        keys.add(
          allowanceKey(file.text, pkg.text, name.text, kind.kind === ts.SyntaxKind.TrueKeyword),
        );
      }
    }
  }
  return keys;
}

/** يقرأ خط الأساس الجاري من الخريطة نفسها عشان أي مدخل جديد يدخل المقارنة. */
function currentBaselineLines() {
  return [...PRE_EXISTING_FILE_ALLOWANCES].flatMap(([file, imports]) =>
    imports.flatMap(({ pkg, names, typeOnly }) =>
      [...names].map((name) => allowanceKey(file, pkg, name, typeOnly)),
    ),
  );
}
/**
 * يقرأ خط الأساس من الأساس المختبَر: الملف في الأساس لو موجود، و null لو مفيشش (إدخال أول).
 *
 * @param {string} base مرجع الأساس
 * @returns {string | null} محتوى الملف في الأساس
 */
function readBaselineAtBase(base) {
  assert.match(base, /^[0-9a-f]{40}$/, `the ratchet base is not a commit sha: ${base}`);
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', shell: false });
  git(['cat-file', '-e', `${base}^{commit}`]);
  const listed = git(['ls-tree', base, '--', BASELINE_PATH]).trim();
  if (listed === '') return null;
  return git(['show', `${base}:${BASELINE_PATH}`]);
}

describe('ADR-0054 §4.1 pre-existing allowance ratchet', () => {
  it('parses multiline rows and treats an empty static baseline as valid', () => {
    const parsed = parseAllowanceBaseline(`
      const PRE_EXISTING_FILE_ALLOWANCES = new Map([
        [
          'use-cases/example.usecase.ts',
          [allow('@pospay/contracts', ['first', 'second'], false)],
        ],
      ]);
    `);
    assert.deepEqual(
      [...parsed],
      [
        allowanceKey('use-cases/example.usecase.ts', '@pospay/contracts', 'first', false),
        allowanceKey('use-cases/example.usecase.ts', '@pospay/contracts', 'second', false),
      ],
    );
    assert.equal(
      parseAllowanceBaseline('const PRE_EXISTING_FILE_ALLOWANCES = new Map([]);').size,
      0,
    );
    assert.throws(() =>
      parseAllowanceBaseline('const PRE_EXISTING_FILE_ALLOWANCES = new Map(compute());'),
    );
  });

  it('never grows: every allowance exists in the tested base with the same package, symbol and kind', () => {
    const base = (process.env.ADR0054_RATCHET_BASE_SHA ?? '').trim();
    // بلا أساس (تشغيل محلي) مفيشش خط أساس يقارن بيه، والشرط بيشتغل في CI بس.
    if (base === '') return;
    const source = readBaselineAtBase(base);
    // الأساس مالوش الملف ده: ده إدخال أول للخط الأساس، فمفيشش حاجة تنكمش منها.
    if (source === null) return;
    const baseSet = parseAllowanceBaseline(source);
    for (const line of currentBaselineLines()) {
      assert.ok(
        baseSet.has(line),
        `${line} is not in the tested base allowance (${base}); the baseline may shrink but never grow`,
      );
    }
  });
});

describe('ADR-0054 §4.1 across the applicable commissions layers', () => {
  const rows = parseAdrScopedTable(readFileSync(ADR_PATH, 'utf8'));

  it('matches every production file of the applicable layers, the listed ones and the unlisted ones', () => {
    const byFile = groupRowsByFile(rows);
    const files = new Set(APPLICABLE_LAYERS.flatMap(layerFiles));
    assert.deepEqual(
      staleBaselineFiles(files, PRE_EXISTING_FILE_ALLOWANCES.keys()),
      [],
      'remove deleted files from the temporary baseline',
    );
    for (const file of files) {
      const sourceText = readFileSync(join(ROOT, MODULE_PREFIX, file), 'utf8');
      assert.deepEqual(
        validateLayerImports(file, sourceText, byFile.get(file)),
        [],
        `${file} is outside the ${layerOf(file)} baseline`,
      );
    }
    assert.ok(files.size > byFile.size, 'the scan must reach the files §4.1 does not name');
  });

  it('refuses the ADR-0054 §4.1 scoped permissions on an unlisted sibling of the same layer', () => {
    for (const permission of SCOPED_PERMISSIONS) {
      const file = `${permission.layer}/unlisted-sibling.ts`;
      const errors = validateLayerImports(file, permission.source, undefined).join('\n');
      assert.match(
        errors,
        new RegExp(
          `unlisted import .* from ${permission.pkg.replace('/', '\\/')} outside the ${permission.layer} baseline`,
        ),
        `${file} must refuse ${permission.pkg}`,
      );
    }
  });

  it('keeps the pre-existing file allowances narrow: another symbol of the same package is refused', () => {
    const file = 'ports/example.port.ts';
    const errors = checkImports(
      file,
      "import type { AllowedCode, OtherCode } from '@pospay/contracts';\n",
      new Map(),
      undefined,
      [allow('@pospay/contracts', ['AllowedCode'], true)],
    ).join('\n');
    assert.match(
      errors,
      /unlisted import OtherCode from @pospay\/contracts outside the ports file allowance/,
    );
  });

  it('keeps the pre-existing file allowances narrow: the same package in another file is refused', () => {
    const file = 'ports/other.port.ts';
    const errors = validateLayerImports(
      file,
      "import type { Tx } from '@pospay/db';\n",
      undefined,
    ).join('\n');
    assert.match(errors, /unlisted import Tx from @pospay\/db outside the ports baseline/);
  });

  it('requires removal of each baseline symbol that is no longer imported', () => {
    const file = 'http/example.controller.ts';
    const errors = checkImports(
      file,
      "import { FirstError } from '@pospay/db';\n",
      new Map(),
      undefined,
      [allow('@pospay/db', ['FirstError', 'SecondError'], false)],
    );
    assert.deepEqual(errors, [`${file}: remove stale baseline symbol SecondError from @pospay/db`]);
  });

  it('keeps a same-package value exception narrow: other contract types work, other values fail', () => {
    const file = 'use-cases/example.usecase.ts';
    const baseline = LAYER_BASELINE['use-cases'];
    const allowances = [allow('@pospay/contracts', ['allowedValue'], false)];
    const granted = "import { allowedValue, type ContractType } from '@pospay/contracts';\n";
    assert.deepEqual(checkImports(file, granted, baseline, undefined, allowances), []);
    const withValue = granted + "import { anotherContractValue } from '@pospay/contracts';\n";
    assert.match(
      checkImports(file, withValue, baseline, undefined, allowances).join('\n'),
      /anotherContractValue from @pospay\/contracts in use-cases\/ must be type-only/,
    );
  });

  it('requires the granted kind: a type import cannot stand in for the granted value', () => {
    const file = 'use-cases/example.usecase.ts';
    const errors = checkImports(
      file,
      "import type { allowedValue } from '@pospay/contracts';\n",
      LAYER_BASELINE['use-cases'],
      undefined,
      [allow('@pospay/contracts', ['allowedValue'], false)],
    ).join('\n');
    assert.match(errors, /allowedValue from @pospay\/contracts must be a value import/);
  });

  it('requires removal of each baseline file that no longer exists', () => {
    const present = 'ports/present.port.ts';
    const removed = 'ports/removed.port.ts';
    assert.deepEqual(staleBaselineFiles(new Set([present]), [present, removed]), [removed]);
  });
});
