# Employee-number allocation under the sequence lock

[Issue #1424](https://github.com/lolotam/PayPos.systems/issues/1424) compares the production allocator from
[TD-4](./spec.md) with a set-based gap query. The experiment supports keeping TD-4 as written. On this
fixture the candidate reduced median elapsed time to 30–32% of the baseline on dense prefixes and
increased it to 112–118% on the sparse tail. The candidate is confined to the opt-in benchmark.

## Method

The baseline calls the shipped [256-row paged batch allocator](../../../packages/db/src/employee-number-allocator.ts).
The candidate finds gaps between occupied numbers with a window query and generates up to the requested
number of free slots. It reads all occupied numbers at or above the counter. Both use the same
`pospay_app` role, tenant transaction, counter lock, and next-counter rule.

Each case had three warm-up pairs and 25 measured pairs, with order alternating during measurement.
Both implementations ran on one application connection against a migrated PostgreSQL 16.16 database in
an isolated loopback lane, with Node v24.21.0 on Windows. Seeding, counter resets, `ANALYZE`, post-run
counter reads, and reporting ran outside the timed window.

- Elapsed time spans the tenant transaction through the COMMIT or ROLLBACK acknowledgement.
- Lock hold is a client-side proxy from the counter's `SELECT FOR UPDATE` acknowledgement through the
  COMMIT or ROLLBACK acknowledgement. It includes client work inside that interval.
- Statements and returned rows count allocator calls at `tx.execute`, including the counter lock row.
  Transaction setup and commit or rollback are included in elapsed time. They are excluded from these counts.
- Timings report medians and nearest-rank p95 from the same run, with candidate-to-baseline ratios under
  PP-165. The opt-in run asserts correctness and has no timing threshold.

## Fixtures and parity

Dense fixtures occupy every number from 1 through 5,000 or 20,000. The sparse fixture occupies 1 through
60 plus 600,000 through 999,000 in steps of 1,000. Batch sizes 1 and 500 represent a single allocation
and the repository's 500-row import fixture. These counts describe synthetic workloads.

The range cases include an exact two-number fit at 999,998, a one-slot shortfall at the same counter,
and a counter of 1,000,000. The shortfall fixture has a row at 999,997 below the counter and a deleted
employee at 999,999. Both paths skip the lower number, treat the deleted employee's number as occupied,
return the same typed exhaustion error, and leave the counter unchanged. The parity test checks
ordered results, final counter, and outcome for all eight cases. Every timed pair also checks matching
ordered results and outcome.

## Results

The arrows show baseline → candidate for the recorded final run. All times are milliseconds. Ratios are
candidate divided by baseline.

| Workload | Batch | Statements | Returned rows | Elapsed median/p95 | Lock hold median/p95 | Elapsed ratios median/p95 |
| --- | ---: | --- | --- | --- | --- | --- |
| Dense 5,000 | 1 | 23 → 4 | 5,001 → 2 | 47.43/63.97 → 15.16/17.32 | 41.64/57.76 → 9.37/11.17 | 0.320/0.271 |
| Dense 5,000 | 500 | 23 → 4 | 5,001 → 501 | 52.02/67.71 → 16.79/21.59 | 46.51/60.31 → 10.48/12.76 | 0.323/0.319 |
| Dense 20,000 | 500 | 82 → 4 | 20,001 → 501 | 139.66/150.90 → 42.11/44.74 | 134.00/145.05 → 36.67/38.56 | 0.302/0.296 |
| Sparse tail | 1 | 4 → 4 | 257 → 2 | 8.34/9.87 → 9.31/10.29 | 3.79/4.31 → 4.70/5.27 | 1.117/1.042 |
| Sparse tail | 500 | 4 → 4 | 257 → 501 | 8.20/8.73 → 9.65/10.54 | 3.63/3.88 → 5.08/5.82 | 1.177/1.207 |
| Top exact | 2 | 4 → 4 | 1 → 3 | 7.96/11.96 → 8.85/11.39 | 3.25/4.30 → 4.22/5.78 | 1.113/0.952 |
| Top exhausted | 2 | 3 → 3 | 2 → 2 | 6.39/8.48 → 7.22/8.93 | 1.98/2.67 → 2.75/3.32 | 1.130/1.054 |
| Counter past top | 1 | 3 → 3 | 1 → 1 | 6.68/7.96 → 7.46/8.80 | 2.00/2.24 → 2.73/3.45 | 1.116/1.106 |

## Recommendation

For 20,000 consecutive occupied numbers, the candidate reduced the median lock-hold proxy from
134.00 ms to 36.67 ms and the allocator statements from 82 to 4. For the sparse 500-row case,
the paged allocator stopped after one read and the candidate took 1.177? its elapsed time. The
candidate also returned 501 rows in that case, versus 257 for paging.

The fixture measures one allocation at a time. It cannot estimate how often these shapes occur in
production or how simultaneous writers affect the result. Keep the existing allocator. If dense
prefixes become a demonstrated operational bottleneck, compare a bounded gap query that keeps early
termination. Any change to TD-4 goes to Waleed through the project manager (PP-117).

## Reproduce

Use a private Postgres lane following the [runbook](../../runbook.md). From the repository root:

```sh
pnpm turbo run build --filter=@pospay/db...
pnpm --filter @pospay/db exec vitest run --config vitest.benchmark.config.ts --disableConsoleIntercept
```

The benchmark emits `EMPLOYEE_NUMBER_ALLOCATION_BENCH` JSON records with the fixture, measurements,
and runtime versions. The explicit config includes only the benchmark file. The default DB config
still collects only `src/**/*.spec.ts`; `vitest list --filesOnly` confirmed it excludes this benchmark.
