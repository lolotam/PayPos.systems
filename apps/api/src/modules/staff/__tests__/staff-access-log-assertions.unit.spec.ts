import { expect, it } from 'vitest';
import { scanFixtureLogs, scanLogWindow } from '../../../../test/staff-access-log-assertions.ts';

const PIN = '8472';
const REQUEST_ID = '01920000-8472-7000-8000-000000000001';
const COMPANY_ID = '01920000-8472-7000-8000-000000000002';
const OTHER_ID = '01920000-8472-7000-8000-000000000003';

const completion = JSON.stringify({
  reqId: REQUEST_ID,
  request_id: REQUEST_ID,
  company_id: COMPANY_ID,
  msg: 'request completed',
});

const scan = (lines: readonly string[]) =>
  scanLogWindow({
    lines,
    requestId: REQUEST_ID,
    identityIds: { company_id: [COMPANY_ID] },
    secrets: [PIN],
  });

it('accepts a digit collision in the verified request and company metadata', () => {
  expect(scan([completion])).toEqual({ leakedLines: [], problems: [] });
});

it('excludes only the numeric duration of the verified request completion', () => {
  const record = JSON.parse(completion) as Record<string, unknown>;
  const lines = [
    JSON.stringify({ ...record, http: { ms: Number(PIN) } }),
    JSON.stringify({ ...record, http: { ms: Number(PIN), note: `pin-${PIN}` } }),
    JSON.stringify({ ...record, http: { ms: PIN } }),
    JSON.stringify({ ...record, msg: 'other record', http: { ms: Number(PIN) } }),
    JSON.stringify({
      ...record,
      reqId: '01920000-0000-7000-8000-000000000009',
      http: { ms: Number(PIN) },
    }),
  ];
  expect(scan(lines)).toEqual({ leakedLines: [2, 3, 4, 5], problems: [] });
});

it.each([
  ['a standalone string', { pin: PIN }],
  ['a standalone number', { pin: Number(PIN) }],
  ['embedded text', { details: { values: [`entered ${PIN}`] } }],
  ['an object key', { [PIN]: 'value' }],
  ['the request ID outside its metadata field', { note: REQUEST_ID }],
  ['the company ID outside its metadata field', { note: COMPANY_ID }],
  ['an unverified trace ID', { request_id: OTHER_ID, msg: 'request completed' }],
])('detects the digits in %s', (_label, record) => {
  expect(scan([completion, JSON.stringify(record)])).toEqual({
    leakedLines: [2],
    problems: [],
  });
});

it('rejects an empty window or a completion from a different request', () => {
  for (const lines of [[], [JSON.stringify({ request_id: OTHER_ID, msg: 'request completed' })]]) {
    expect(scan(lines).problems).toEqual(['the window has no completion line for the request']);
  }
});

it('rejects a malformed line even when the request completion is present', () => {
  expect(scan([completion, 'incomplete JSON']).problems).toEqual([
    'log line 2 is not a JSON object',
  ]);
});

it('rejects duplicate fields, including metadata that would overwrite an earlier value', () => {
  const overwritten = `{"reqId":"${PIN}","reqId":"${REQUEST_ID}","note":"quoted \\"key\\": value"}`;
  const nested = `{"note":{"pin":"${PIN}","pin":"hidden"}}`;
  expect(scan([completion, overwritten, nested]).problems).toEqual([
    'log line 2 contains duplicate fields',
    'log line 3 contains duplicate fields',
  ]);
  expect(scan([completion, JSON.stringify({ note: '"key": value' })]).problems).toEqual([]);
});

it('scans the fixture beyond the request window and ignores only its expected metadata', () => {
  const lines = [
    JSON.stringify({ request_id: REQUEST_ID, company_id: COMPANY_ID }),
    JSON.stringify({ ...JSON.parse(completion), http: { ms: Number(PIN) } }),
    JSON.stringify({ msg: `PIN_${PIN}-submitted`, request_id: REQUEST_ID }),
    JSON.stringify({ note: COMPANY_ID }),
    JSON.stringify({ http: { ms: Number(PIN) } }),
    JSON.stringify({ reqId: OTHER_ID }),
  ];
  expect(
    scanFixtureLogs({ lines, identityIds: { company_id: [COMPANY_ID] }, secrets: [PIN] }),
  ).toEqual({ problems: [], leakedLines: [3, 4, 5, 6] });
});

it('requires a fixture completion and reports duplicate records by line number', () => {
  const lines = [`{"pin":"${PIN}","pin":"hidden"}`];
  expect(scanFixtureLogs({ lines, identityIds: {}, secrets: [PIN] })).toEqual({
    problems: [
      'log line 1 contains duplicate fields',
      'the fixture has no request completion line',
    ],
    leakedLines: [],
  });
});
