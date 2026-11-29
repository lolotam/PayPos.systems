const COMPLETION = 'request completed';
const UUID_V7 = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

interface LogWindow {
  readonly lines: readonly string[];
  readonly requestId: string;
  readonly identityIds: Readonly<Record<string, readonly string[]>>;
  readonly secrets: readonly string[];
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return undefined;
}

function fieldCount(value: unknown): number {
  if (Array.isArray(value))
    return value.reduce<number>((count, item) => count + fieldCount(item), 0);
  if (typeof value !== 'object' || value === null) return 0;
  return Object.values(value).reduce<number>((count, item) => count + 1 + fieldCount(item), 0);
}

// For valid JSON, only an object key is a string token followed by a colon.
function hasDuplicateFields(line: string, parsed: Record<string, unknown>): boolean {
  const keyCount = [...line.matchAll(/"(?:[^"\\]|\\.)*"\s*:?/g)].filter(([token]) =>
    token.endsWith(':'),
  ).length;
  return keyCount !== fieldCount(parsed);
}

const isCompletion = (line: Record<string, unknown>, requestId: string): boolean =>
  line['msg'] === COMPLETION && line['request_id'] === requestId;

/** Exclude only the verified metadata values at their expected top-level keys. */
export function scanLogWindow({ lines, requestId, identityIds, secrets }: LogWindow) {
  const logs = parseLogs(lines);
  const leakedLines = findLeaks(logs.records, new Set([requestId]), identityIds, secrets);
  if (!logs.records.some(({ record }) => isCompletion(record, requestId))) {
    logs.problems.push('the window has no completion line for the request');
  }
  return { leakedLines, problems: logs.problems };
}

function parseLogs(lines: readonly string[]) {
  const problems: string[] = [];
  const records: { line: number; record: Record<string, unknown> }[] = [];
  lines.forEach((line, index) => {
    const parsed = parseLine(line);
    if (parsed === undefined) {
      problems.push(`log line ${index + 1} is not a JSON object`);
      return;
    }

    if (hasDuplicateFields(line, parsed)) {
      problems.push(`log line ${index + 1} contains duplicate fields`);
      return;
    }
    records.push({ line: index + 1, record: parsed });
  });
  return { problems, records };
}

function withoutCompletionDuration(
  record: Record<string, unknown>,
  requestIds: ReadonlySet<string>,
): Record<string, unknown> {
  const id = record['request_id'];
  if (
    typeof id !== 'string' ||
    !requestIds.has(id) ||
    !isCompletion(record, id) ||
    (record['reqId'] !== undefined && record['reqId'] !== id)
  ) {
    return record;
  }
  const http = record['http'];
  if (typeof http === 'object' && http !== null && 'ms' in http && typeof http.ms === 'number') {
    return { ...record, http: { ...http, ms: null } };
  }
  return record;
}

function findLeaks(
  records: ReturnType<typeof parseLogs>['records'],
  requestIds: ReadonlySet<string>,
  identityIds: LogWindow['identityIds'],
  secrets: LogWindow['secrets'],
) {
  return records.flatMap(({ line, record }) => {
    const inspectable = { ...withoutCompletionDuration(record, requestIds) };
    for (const [key, value] of Object.entries(record)) {
      if (
        typeof value === 'string' &&
        (((key === 'reqId' || key === 'request_id') && requestIds.has(value)) ||
          (Object.hasOwn(identityIds, key) && identityIds[key]?.includes(value)))
      ) {
        inspectable[key] = null;
      }
    }
    const text = JSON.stringify(inspectable);
    return secrets.some((secret) => text.includes(secret)) ? [line] : [];
  });
}

/** Fixture requests use generated UUIDs; completion records identify IDs and numeric durations. */
export function scanFixtureLogs({ lines, identityIds, secrets }: Omit<LogWindow, 'requestId'>) {
  const { records, problems } = parseLogs(lines);
  const requestIds = new Set<string>();
  for (const { record } of records) {
    const id = record['request_id'];
    if (
      typeof id !== 'string' ||
      !UUID_V7.test(id) ||
      !isCompletion(record, id) ||
      (record['reqId'] !== undefined && record['reqId'] !== id)
    ) {
      continue;
    }
    requestIds.add(id);
  }
  if (requestIds.size === 0) problems.push('the fixture has no request completion line');
  return { problems, leakedLines: findLeaks(records, requestIds, identityIds, secrets) };
}

type RequestScan = Omit<LogWindow, 'lines'> & {
  readonly source: { since(mark: number): readonly string[] };
  readonly mark: number;
};

/** Allow the response hook to finish before inspecting the complete request window. */
export async function scanRequest({ source, mark, ...window }: RequestScan) {
  let lines = source.since(mark);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (
      lines.some((line) => {
        const record = parseLine(line);
        return record !== undefined && isCompletion(record, window.requestId);
      })
    )
      break;
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    lines = source.since(mark);
  }
  return scanLogWindow({ ...window, lines });
}

export function requestIdOf(response: { readonly headers: Record<string, unknown> }): string {
  const id = response.headers['x-request-id'];
  if (typeof id !== 'string' || !UUID_V7.test(id)) {
    throw new Error('the response has no generated request ID');
  }
  return id;
}
