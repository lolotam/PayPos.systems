# Employee-number allocation under the sequence lock

[Issue #1424](https://github.com/lolotam/PayPos.systems/issues/1424) compares the production allocator from
[TD-4](./spec.md) with a set-based gap query. The candidate is confined to
the opt-in benchmark. Keep TD-4 as written pending evidence that dense prefixes affect production.

## Method

The baseline calls the shipped [256-row paged batch allocator](../../../packages/db/src/employee-number-allocator.ts).
The candidate finds gaps between occupied numbers with a window query and generates up to the requested
number of free slots. It reads all occupied numbers at or above the counter. Both use the same
`pospay_app` role, tenant transaction, counter lock, and next-counter rule.

Each case had three warm-up pairs and 25 measured pairs, with order alternating during measurement.
Both implementations ran on one application connection against a migrated PostgreSQL 16.16 database in
an isolated loopback lane, with Node v24.21.0 on Windows. Seeding, counter resets, `ANALYZE`, post-run
counter reads, and reporting ran outside the timed window. Production uses PostgreSQL 18.
Loopback also minimises the cost of sequential round trips. These measurements describe the local
comparison and cannot predict production timings.

- Elapsed time spans the tenant transaction through the COMMIT or ROLLBACK acknowledgement.
- Lock hold is a client-side proxy from the counter's `SELECT FOR UPDATE` acknowledgement through the
  COMMIT or ROLLBACK acknowledgement. It includes client work inside that interval.
- Statements and returned rows count allocator calls at `tx.execute`, including the counter lock row.
  Transaction setup and commit or rollback are included in elapsed time. They are excluded from these counts.
- Timings report medians and nearest-rank p95 from the same run, with candidate-to-baseline ratios under
  PP-165. The opt-in run asserts correctness and has no timing threshold.

## Fixtures and parity

Dense fixtures occupy every number from 1 through 5,000 or 20,000. The sparse fixture occupies 1 through
60 plus 600,000 through 999,000 in steps of 1,000. Both sizes call the batch allocator. A batch
of 1 represents a one-row import, and 500 is the import fixture's maximum. Staff creation uses
a separate single-number entry point. These fixtures describe synthetic workloads, including
the case where occupied numbers extend ahead of the stored counter.

The range cases include an exact two-number fit at 999,998, a one-slot shortfall at the same counter,
and a counter of 1,000,000. The shortfall fixture has a row at 999,997 below the counter and a deleted
employee at 999,999. Both paths skip the lower number, treat the deleted employee's number as occupied,
return the same typed exhaustion error, and leave the counter unchanged. The parity test checks
ordered results, final counter, and outcome for all nine cases. The multiple-gap fixture starts
at 3, ignores occupied numbers 1 and 2, skips a deleted employee's occupied number 4, and takes
nine numbers across five free runs. The expected ordered allocation is 3, 5, 6, 8, 9, 11, 12, 14, 15,
with a final counter of 16. Every timed pair also checks matching ordered results and outcome.

## Results

The arrows show baseline → candidate for the recorded run. All times are milliseconds. Ratios are
candidate divided by baseline.

| Workload | Batch | Statements | Returned rows | Elapsed median/p95 | Lock hold median/p95 | Elapsed ratios median/p95 |
| --- | ---: | --- | --- | --- | --- | --- |
| Dense 5,000 | 1 | 23 → 4 | 5,001 → 2 | 41.20/44.92 → 13.93/17.51 | 36.03/38.77 → 8.53/10.41 | 0.338/0.390 |
| Dense 5,000 | 500 | 23 → 4 | 5,001 → 501 | 43.46/55.09 → 14.92/16.30 | 38.13/50.16 → 9.29/10.04 | 0.343/0.296 |
| Dense 20,000 | 500 | 82 → 4 | 20,001 → 501 | 135.43/149.24 → 42.07/44.43 | 129.10/142.68 → 36.67/38.62 | 0.311/0.298 |
| Sparse tail | 1 | 4 → 4 | 257 → 2 | 8.28/11.54 → 9.43/11.90 | 3.66/5.02 → 4.62/6.37 | 1.139/1.031 |
| Sparse tail | 500 | 4 → 4 | 257 → 501 | 8.40/9.17 → 9.76/11.14 | 3.69/4.18 → 5.12/5.91 | 1.161/1.215 |
| Multiple free runs | 9 | 4 → 4 | 5 → 10 | 8.16/10.81 → 9.10/12.30 | 3.35/4.86 → 4.52/6.09 | 1.115/1.138 |
| Top exact | 2 | 4 → 4 | 1 → 3 | 8.24/9.85 → 9.28/15.12 | 3.47/4.41 → 4.38/6.89 | 1.125/1.534 |
| Top exhausted | 2 | 3 → 3 | 2 → 2 | 7.47/8.78 → 7.78/10.54 | 2.19/2.85 → 3.06/3.92 | 1.041/1.200 |
| Counter past top | 1 | 3 → 3 | 1 → 1 | 6.96/8.27 → 7.95/11.07 | 2.12/2.78 → 2.92/4.15 | 1.142/1.338 |

## Recommendation

Dense fixtures show a substantial reduction in allocator statements and in measured lock hold.
In the sparse 500-row fixture, paging stops after its first occupied page and returns 257 rows
including the lock row. The candidate reads the full occupied tail on the server and returns 501
rows to the client. The short-case timing differences are small in milliseconds and vary between the
median and p95. Treat those differences as observations from this run.

The fixture measures one allocation at a time. It cannot estimate how often these shapes occur in
production or how simultaneous writers affect the result. Keep the existing allocator. If dense
prefixes become a demonstrated operational bottleneck, compare a bounded gap query that keeps early
termination. Any change to TD-4 goes to Waleed through the project manager (PP-117).

## Reproduce

Use a local Docker Unix socket or Windows named pipe for both lane creation and the benchmark. If
`DOCKER_HOST` is exported with a TCP or SSH endpoint, unset it first (`unset DOCKER_HOST`, or
`Remove-Item Env:DOCKER_HOST` in PowerShell): while it is set and `DOCKER_CONTEXT` is not, `docker
context use` only changes the saved context and the override stays in effect. Then select a local
socket-based context before running either command. An exported `DOCKER_CONTEXT` also wins over
`docker context use`: if it names a remote context, unset it the same way (`unset DOCKER_CONTEXT` or
`Remove-Item Env:DOCKER_CONTEXT`) before selecting a saved context. Alternatively, export
`DOCKER_CONTEXT` set to a local socket-based context, which takes precedence over `DOCKER_HOST`.
Unsetting only affects the current shell: if either variable comes from your profile or user
environment, remove it there too. Create a private Postgres lane in this worktree following the
[runbook](../../runbook.md). The benchmark verifies the Docker transport, usable container, worktree
owner label, and Postgres loopback endpoint before privileged test setup.
From the repository root:

```sh
node scripts/test-db/lane.mjs up bench-1424
pnpm turbo run build --filter=@pospay/db...
pnpm --filter @pospay/db exec vitest run --config vitest.benchmark.config.ts --disableConsoleIntercept
```

The benchmark emits `EMPLOYEE_NUMBER_ALLOCATION_BENCH` JSON records with the fixture, measurements,
and runtime versions. The explicit config includes only the benchmark file. The default DB config
still collects only `src/**/*.spec.ts`; `vitest list --filesOnly` confirmed it excludes this benchmark.

When finished with the disposable benchmark lane, run `node scripts/test-db/lane.mjs down bench-1424`
to remove its container, volume, and worktree override.
