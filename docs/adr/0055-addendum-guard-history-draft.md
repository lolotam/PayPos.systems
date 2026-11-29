# Addendum to ADR-0055 — the macOS guard's history read at the measured volume

> **Accepted on 2026-11-29.** Waleed chose alternative E, accepting safe refusal at the
> measured volume. Alternative A, the cumulative ledger, must be implemented and verified
> before the repository becomes private. Waleed explicitly approved this deferral under PP-285.
> The PR admission leg stays read-only, and the slot release job with `contents: write`
> is restricted to `push` and `workflow_dispatch`.

**Related:** [ADR-0055 §6 decision 6](./0055-store-apps-capacitor-shell.md) (the six guard
rules), [spec 065](../specs/065-mob-app-shell/spec.md), PR #1395 (M-1b).

## 1. Why this addendum exists

The guard has to answer one question before any macOS runner starts: *does this repository's
own macOS usage this month still fit under the allowance?* ADR-0055 decision 6 rule 3 answers it
by reading the repository's own macOS jobs and adding their minutes.

Two reviews of the M-1b guard found the answer unreliable on the live data, and the
measurements below show why. One finding is a defect in the guard's own code and is fixed in
this branch. The other is a property of the repository's volume: at the measured volume, the
read that ADR-0055 prescribes cannot be completed inside the admission job's own budget with
the permissions ADR-0055 prescribes. The owner decision in section 7 sets the interim behavior.

## 2. What was measured

Read-only against `lolotam/PayPos.systems` on 2026-11-29 (no write of any kind):

| Measure | Value |
| --- | --- |
| `mobile.yml` runs, all time | **2144** (2026-10-24 → 2026-11-29) |
| Runs created or updated inside the current month (2026-11-01 →) | **1709** |
| Run events | `pull_request` **1659**, `push` 470, `workflow_dispatch` 15 |
| Runs with `run_attempt > 1` | **9** |
| Run-list pages for the ADR window (`cycleStart − 30 days` → now) | **22** (100 runs per page) |
| Job pages for that window (one page per run) | **2144** |
| Sequential latency of one job page | a 40-request sample: mean **545 ms**; the end-to-end rate over 374 real requests: **964 ms** |
| Cost of one complete read at that volume | **1731 requests** (22 + 1709), **≈ 16–28 minutes** |
| The same read over the whole ADR window | **2166 requests**, **≈ 20–35 minutes** |
| `GITHUB_TOKEN` core rate limit | 5000 requests/hour (measured: 314 used at the time) |
| The admission job's own timeout (`macos-preflight`) | **10 minutes** |

Two API facts, also measured, shape every alternative below:

- `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?filter=all` returns **every attempt's**
  jobs (16 jobs for a two-attempt run, 24 for a three-attempt run), and each job carries **its
  own `run_attempt`**. `GET .../attempts/{n}/jobs` returns the *same* mixed timestamps, so it is
  not a workaround.
- GitHub **mixes timestamps across attempts**: on run `46086942066` (attempt 2) the `ios` job
  entry reads `created 00:22:44`, `started 00:22:44`, `completed 00:16:17` — the completion
  time belongs to attempt 1. On run `45295177620` (attempt 3) an attempt-1 entry reads
  `started 00:12:14`, `completed 00:12:13`.

## 3. The two HIGH findings

### HIGH 1 — the guard refused every admission once a re-run existed (fixed here)

The shipped read threw `job completedAt precedes startedAt` on GitHub's real re-run payload,
and the throw aborted the whole history read. Reproduced against the live repository (read-only):

```
listMacosJobs FAILED on the real re-run payload: job completedAt precedes startedAt
```

Because the throw happened while reading the history, **no** macOS job was counted — not the
re-run's, and not the 1659 `pull_request` runs' either. The guard then refused the admission
(rule 6), so the iOS build stopped on the branch and the allowance was never enforced.

The shipped read also labelled every job with the **run's** latest `run_attempt`, which discards
the per-job attempt the API provides, so a re-run's job could not be attributed to its attempt.

**Fixed in this branch** (ADR-0055 unchanged):

- the attempt comes from the job itself (`job.run_attempt`), so each attempt is counted once and
  only once, and a job of our own attempt is recognised as ours;
- a job whose duration cannot be computed (no completion time, or a completion time before the
  start — the mixed re-run data) is charged **the job's timeout**, which is the largest a job
  can consume because GitHub kills it there. The count can therefore only go up, never down;
- a job that never ran (`conclusion: skipped`) is charged nothing: it never took a runner;
- an unreadable history still refuses the run (rule 6).

### HIGH 2 — the API use was neither complete nor correctly bounded (bounded here; the volume is open)

The shipped caps were 10 run pages and 400 history requests (200 runs). At the measured volume
the read **always** failed, before counting anything:

```
listMacosJobs FAILED after 23122 ms
  message: the run history is too long to read
  requests spent: 10
```

The ADR's window needs 22 pages and 2144 runs. The allowance arithmetic was also wrong: the
read granted `runs × 2` requests while a run actually costs one job page, and the run-list
pages were charged to the *admission* budget instead of the history budget, so the admission's
own slot writes could hit the ceiling.

**Fixed in this branch:** two separate budgets (the admission's 60 requests for the slots and
commits; the history's own budget for the reads), the history budget granted **exactly** per
request, an explicit page cap, and a **time budget** for the read. Both bounds fail closed with
a measured reason, and the read never truncates silently.

Against the live repository, with the shipped defaults, the fixed read now refuses like this
instead of dying after ten requests:

```
listMacosJobs refused after 360s
  message: the monthly history did not fit in the time budget (374 requests in 360369 ms, the budget is 360000 ms)
  history requests: 374
```

## 4. What is still open: the volume

With the code fixed, the read is correct — but at the measured volume it cannot *finish* in the
admission job:

| Constraint | Measured need | Available |
| --- | --- | --- |
| Requests per admission | 1731 | the token's 5000/hour, shared with every other workflow |
| Wall-clock per admission | ≈ 16–28 minutes (545–964 ms per request, measured) | the admission job's 10-minute timeout |
| Concurrency | two admissions can overlap | 5000/hour would be exceeded by three |

There is **no aggregate minutes endpoint** that ADR-0055 may use. The account billing figures
(`/users/{user}/settings/billing/actions`, `/orgs/{org}/settings/billing/actions`) are the only
API that reports macOS minutes directly, and APP-Q20 forbids them: no account token, and the
endpoint needs a far broader scope than a workflow token. So the count can only come from the
per-job timestamps, and there is one page of timestamps per run.

Reading less than the whole window is not an option: a run that GitHub re-ran inside the month
keeps its old `created_at`, so the window has to reach 30 days before the month start (ADR-0055
decision 6 says the same). And the `pull_request` runs are 77 % of the volume — they are the
runs that push the read over the job's timeout.

**Conclusion: with the existing GitHub APIs and the existing permissions, correctness at the
measured volume is not reachable.** The alternatives below need an owner decision.

## 5. The alternatives

None of these is chosen here. Each entry lists what it needs, how it stays complete, what the
migration and backfill look like, and what it costs.

### A. A cumulative record (a ledger ref) — the only alternative that is complete *and* bounded

The guard keeps the counted minutes in a ref next to the slot refs (`refs/mobile-guard/usage`),
exactly like the slots already do, and each admission reads only the **delta** since the last
count.

- **Needs**: the same `actions: read` + `contents: write` the slot jobs already hold; one more
  ref and one more commit format; a per-cycle backfill (below).
- **Completeness**: every run that can hold a macOS job inside the month is enumerated from the
  run list (22 pages, cheap); a run's jobs are read only when the run is new or its
  `run_attempt` increased, and only the attempts above the recorded one are added. The count is
  therefore the sum of every finished macOS job of the cycle, counted once.
- **Migration and backfill**: the ledger must exist **before** the first macOS job of the cycle,
  or the usage before it is unknown and the count is wrong. So each cycle needs one complete
  read (1731 requests, ≈ 16–28 minutes) to seed it — a job of its own, not the admission. Until
  that backfill has run for the current cycle, the ledger is missing and the guard must refuse
  (fail closed), which blocks the iOS builds of that cycle until it runs.
- **Tradeoffs**: a new artifact that must be protected and backfilled; a compare-and-swap
  conflict between two concurrent admissions (the slot refs already have this shape); the
  backfill's own cost and its own failure mode; and the pull_request leg **cannot** maintain the
  ledger, because ADR-0055 decision 6 gives the write token to "the two small Ubuntu jobs that
  reserve and free a slot" and the PR admission leg is not one of them.

### B. Keep the complete read and give it the budget it needs

Raise the history cap to the measured need and give the admission job a timeout that fits
(≈ 20 minutes instead of 10).

- **Needs**: a longer `timeout-minutes` on `macos-preflight` and a larger request cap — both
  workflow changes, no new permissions.
- **Completeness**: unchanged; the read is already complete when it finishes.
- **Migration and backfill**: none.
- **Tradeoffs**: one admission consumes ≈ 35 % of the repository's hourly rate limit and a
  fifth of the job's time; three concurrent admissions exhaust the limit and the guard starts
  refusing for reasons that have nothing to do with macOS minutes. The iOS builds would be
  serialised behind a slow preflight.

### C. Narrow what has to be counted

Count only the runs that can hold a macOS job — for example by giving the workflow a `paths:`
filter so that a pull_request that touches nothing under `apps/business/**` never starts a run
at all.

- **Needs**: a workflow change (a `paths:` filter), which changes when the workflow reports.
- **Completeness**: complete, if the filter is exactly the condition under which the `ios` job
  exists. The `changes` job already computes that condition per run, but the API does not expose
  it, so the filter has to be expressed in the workflow itself and kept in step with it.
- **Migration and backfill**: the history before the filter exists still has to be read once.
- **Tradeoffs**: the workflow's report is lost for the runs that no longer start; the filter
  becomes a second source of truth for "when does the iOS build need a macOS runner"; and it
  reduces the *volume of runs*, not the *cost per run*.

### D. Read the account's billing figure

`/users/{user}/settings/billing/actions` reports the account's macOS minutes directly.

- **Needs**: an account token with a scope far beyond a workflow token.
- **Completeness**: complete for the account, not for the repository — it cannot separate this
  repository from any other.
- **Tradeoffs**: **ruled out by APP-Q20** (owner decision 2026-10-23: "no account token"), and
  it would breach the repository's own decision to hold no account credentials. Listed only so
  the option set is complete.

### E. Accept the refusal, with the $0 budget as the backstop

Change nothing further: at today's volume the guard refuses in enforce mode, the iOS builds of
the enforce path do not run, and the account's Actions budget at $0 with usage stopped at the
limit (O-5) remains the hard backstop that guarantees no money is spent.

- **Needs**: nothing.
- **Completeness**: the count is never produced, so the allowance is never enforced by the
  guard; the safety comes from the billing backstop alone.
- **Tradeoffs**: the ADR's rule 4 (a fixed monthly allowance) is not enforced while the volume
  is what it is; the repository is public today, so macOS minutes are free and nothing is
  billed, but the guarantee disappears when the repository becomes private.

## 6. A second question the same measurements raise

The `pull_request` admission job (`macos-preflight-pr`) holds `actions: read` and
`contents: read` — **no write token**. ADR-0055 decision 6 gives the write token to "the two
small Ubuntu jobs that reserve and free a slot", and the PR leg is not one of them. On a
private repository the PR leg therefore cannot reserve a slot at all, so the stage-B iOS check
on a pull request (ADR-0055: "a PR only when it changes `apps/business/**`, `mobile.yml` or a
`@capacitor/*` dependency") cannot run there. The approved PR leg remains read-only and the
release job excludes `pull_request`.

## 7. Owner decision

Waleed, 2026-11-29, about 11:58 Kuwait: «نكتفي بالإصلاحات، ونبني السجل قبل ما الريبو يبقى private (المقترح)».

The ledger implementation must establish backfill ownership and prove completeness before the
visibility change. Existing admission timeouts, allowances and permissions apply in the interim.

## 8. The second correction on #1395 (2026-11-29)

The second review round (MergePilot on head `20f0edef6`) reported five correctness findings
in the guard's counting and in the workflow scanner. All five are fixed here. The owner
decision above (alternative E), the allowance, the slots, the permissions and the spend
limits are unchanged.

- **An unknown start time erased completed usage.** A macOS job with a completion time but
  no `started_at` was charged zero minutes, so a finished build could be admitted for
  free. A job whose start is unknown is now charged the whole job timeout (45 minutes) —
  the largest it can consume, because GitHub kills it there. The one exception is a job
  the record says never ran (`conclusion: skipped`), which took no runner at all.
- **A finished job was counted twice with its own reservation.** The release job waits for
  the whole iOS matrix, so a finished flavour keeps its slot for a while; the count then
  held both the job's real minutes and the reservation's timeout. When the match is
  certain (same run, same attempt, and the job's name is the one the reservation names),
  the reservation is replaced by the job's real minutes — a job is either finished or
  admitted, never both. When the match is not certain, the conservative timeout stays and
  the count can only go up.
- **Two different jobs could share one identity.** The fallback job id (the job's index in
  the page) restarted on every page, so two jobs of one run could get the same key and the
  second one was dropped from the count. The job's GitHub id is now required, and a job
  without one refuses the whole read (fail closed).
- **The time budget did not bound the reads in flight.** The six-minute budget was checked
  only before each request, so a slow request or a slow response body ate the time
  reserved for the slot writes, and the last page could still be admitted after the
  budget. The budget now aborts the request itself, the body read is inside the same
  budget, and the read is checked once more before it returns.
- **The workflow scanner missed runner selectors.** The scanner read `runs-on` with an
  expression that stopped at the first comma, and it cleared the runner context before an
  indentless sequence, so `runs-on: [self-hosted, macos]` and an indentless
  `runs-on:` / `- macos-latest` list both passed. The scanner now reads the complete
  job-level runner selector (a block sequence indented or not, a flow sequence, a block
  scalar), never reads a selector written inside a shell block, and refuses any form it
  cannot read (fail closed) instead of letting it through.

Separately, the Xcode build phase pointed at the wrong directory: `SRCROOT` is
`apps/business/ios/App` (the directory that holds `App.xcodeproj`), so the shared script
was looked up in `apps/business/ios/scripts/` instead of `apps/business/scripts/`, and
every iOS build failed before compilation. The path is now
`$SRCROOT/../../scripts/native-flavour.mjs`, and the synthetic test builds its tree at the
real `ios/App` depth instead of one level above it.

The correction also split the guard's script into single-responsibility modules, so no
file is over the project's 400-line limit: `macos-guard-time.mjs` (the strict UTC
timestamps), `macos-guard-history.mjs` (the monthly read), `macos-guard-yaml.mjs` (the
YAML primitives), `macos-guard-workflow.mjs` (the workflow scanner), plus the existing
`macos-guard-accounting.mjs` and `macos-guard-slots.mjs`. No behaviour outside the five
findings and the Xcode path changed.

### 8.1 Why the scanner does not use a declared YAML parser

No YAML parser is **declared** anywhere in the repository: `yaml` in `pnpm-lock.yaml` is
only an optional peer of `vite`, `js-yaml` is only a transitive dependency of
`@redocly/openapi-core`, and neither is listed in any `package.json` nor resolvable from
`apps/business/scripts` (pnpm does not hoist, and `import('js-yaml')` fails from the app
and from the repository root).

Declaring one would cost three things together:

1. **a new dependency** in `apps/business/package.json` (name and exact version);
2. **a `pnpm-lock.yaml` change**: a new `importers` entry for `apps/business` (specifier
   and resolved version). The `js-yaml@4.3.2` snapshot already exists in the lockfile
   through `@redocly/openapi-core`, so the diff would be small — but the lockfile is
   generated by `pnpm install` and has to move with every release;
3. **an install step in the `changes` job**: the scanner runs today with no
   `pnpm install` at all (there is no `node_modules` in that job), so a package that is
   not installed cannot be imported. `changes` has `timeout-minutes: 5`, so installing the
   workspace inside it risks that job's timeout.

The choice here is therefore **no new dependency**. The scanner is written by hand in
`apps/business/scripts/macos-guard-yaml.mjs` and refuses (fail closed) any YAML shape it
does not understand, so the ceiling can never drop below zero. The cost is that this is
not a complete YAML parser; the cost is acceptable because the file under inspection is
narrow — a job-level runner selector and a job-level reusable workflow call, the only two
places that can open a macOS runner.

Adopting a full parser is a dependency decision, not part of this correction, and it needs
its own review.

## 9. The third correction on #1395 (2026-11-29)

The third review round reported six findings, two in the guard's counting and four in the
workflow scanner. The owner decision (alternative E), the allowance, the slots, the
permissions, the pull-request leg without a write token, the release job that excludes
`pull_request` and the spend limits are unchanged. No new dependency, no new test file and
no CI change: `mobile.yml` and `apps/business/package.json` list the same test files.

- **A reservation matches only the same job.** A running job is no longer left out of the
  count because some reservation of its run and attempt is live. It is left out only when it
  is, exactly, the job of a reservation that is still charged at its timeout, or the job
  this admission is for. A sibling job of the same run with no reservation is charged at
  the job timeout. The match is one to one: a reservation with two candidate jobs matches
  none, so both stay charged.
- **The attempt of a job is never guessed.** A job that GitHub returns without
  `run_attempt` keeps an unknown attempt, and an unknown attempt never matches a
  reservation. The reservation then keeps its timeout and the job is charged its own
  minutes, so the count can only go up (a conservative double charge). A job whose attempt
  is known and equal to the one in the owner key is matched as before.
- **Scanner offsets use the indentation only.** The value offset was computed from the
  length difference of the whole line, so trailing spaces (or spaces before an inline
  comment) moved it past the start of the runner label.
- **Blank and comment-only lines no longer end a runner list.** Both the indented and the
  aligned block lists are read to their end.
- **`jobs:` is inspected, not skipped.** A `jobs:` that carries any value on its own line
  (a flow mapping, an alias, a tag) is refused: the scanner does not parse an inline jobs
  collection. A workflow with no readable top-level `jobs` key, an empty `jobs`, or a
  second `jobs` key is refused, as is any job that is empty, an alias or a list item.
- **Keys and labels are an allow-list.** Top-level keys, job names, job-level keys and flow
  keys must be plain names; runner labels must match a plain label pattern. A quoted
  key or label is decoded (`''` in single quotes), a backslash escape, an anchor, an alias,
  a tag or a merge key is refused instead of being compared as a different string than the
  one GitHub reads, and a runner list element that is a block scalar, a nested list or a
  mapping is refused. A flow `runs-on` list with a non-scalar element is no longer
  silently filtered.

The scanner keeps the decision of 8.1: it stays a small hand-written reader that accepts
only what it understands. A refused file costs one rewrite of that file; a wrongly accepted
one would let macOS minutes through unaccounted.
