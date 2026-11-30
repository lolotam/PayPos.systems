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

## 10. The fourth correction on the M-1b guard branch (2026-11-30)

This section records the continuation of the M-1b guard work on its own branch
(`fix/mob-m1b-guard-1408`), which carries the issues #1408, #1409, #1410 and #1411 that
the fourth review round on #1395 raised. The owner decision above (alternative E), the
allowance, the slots, the permissions, the read-only pull-request admission leg, the release
job that excludes `pull_request` and the spend limits are unchanged. ADR-0055 decision 6 is
unchanged; the guard still counts this repository's own macOS minutes with no account token
(APP-Q20) and still reads the whole pull-request and macOS history.

### 10.1 The admission validates the allowance against one consistent view (#1408)

Two findings from the fourth round were about the admission's own consistency.

- **A reservation is matched against every candidate, not against one job state at a time.**
  A finished job and an unfinished job can share a run, an attempt and a display name while
  having different job ids. The reservation was matched against the finished jobs first, so
  the finished one replaced the reservation's timeout charge even though the reservation
  could belong to the unfinished one. The match is now computed over all the deduplicated
  candidates at once: a reservation with more than one candidate matches none, so it keeps
  its timeout and every candidate is charged. The count can only go up.
- **A claim is built on the generation the usage snapshot saw.** The admission read the
  slots and the history once, and then claimed a slot from that snapshot. Another run could
  reserve a slot, run its jobs and release the slot in between, so the claim took a free
  slot against a usage view that never saw the work in between, and both admissions were
  admitted against the same remaining allowance. Every slot now carries its ref generation
  (a released slot keeps it too), the claim is a compare-and-swap from that generation, and
  a slot whose ref moved since the snapshot — a new reservation, a release, a reclaim — is
  refused with the reason that the monthly allowance cannot be trusted. The guard fails
  closed on uncertainty, as decision 6 rule 6 requires.

- **The whole reservation generation is validated, not only the slot that was taken.** The
  compare-and-swap protects the one ref the claim writes. A slot the claim never touches
  (a live reservation of another job, a released slot, an empty index) and a slot the same
  owner already held (a re-used reservation) were not protected, although a job can start or
  finish and release such a slot while the history is being read. After the claim, the guard
  re-reads every slot and requires each slot that is not its own to carry exactly the ref
  generation the usage snapshot saw, and each owner it reserved for to still hold a slot.
  Any difference — or a slot that cannot be re-read — refuses the admission, and the guard
  releases the reservations it has just taken, so a refusal never leaves a held slot. An
  owner that already holds a live slot re-uses that one instead of taking a second.
- **The limit of this check.** GitHub offers a compare-and-swap on one ref, not on several,
  so the guard cannot make "read the usage, then reserve" atomic across the slots. Two
  admissions that overlap each see the other's reservation in their own post-claim check, so
  the worst outcome is that both refuse and a later attempt succeeds; the allowance is never
  spent twice. A reservation that is released while an admission runs also refuses it, by the
  same rule, because the released job's minutes may be missing from the history that was read.
  Such an admission is refused once and admitted on the next attempt.

The consequence is deliberate: two admissions that overlap can no longer both be admitted,
because the second one sees a ref that moved since its own snapshot. A run's two flavours
are still admitted together in one batch on one snapshot, and the batch is charged once —
the first reservation is not counted on top of the room the allowance already reserves for
the K slots. The cumulative ledger of alternative A remains the prerequisite for a private
repository, and it is what will replace this check with an incremental and consistent count.

### 10.2 The Xcode phase declares its inputs and finds Node.js (#1409)

The Xcode build phase that checks the synced Capacitor application id had no declared
input paths and looked for `node` on `PATH` only. The phase now declares the shared script
and the synced config as its inputs, so a build that sandboxes the script phase knows what
it may read, and it resolves a **supported** Node.js (24 or newer, the repository's `engines` and
`.nvmrc`) in this order: `NODE_BINARY` when it is set — it must be an **absolute path** to
a supported node, and any other value (a relative path, a missing file, an older node) is a
clear failure, never a silent fallback — then `node` on `PATH`, then the known installed
locations (`/usr/local/bin/node`, `/opt/homebrew/bin/node`, `~/.volta/bin/node`,
`~/.local/bin/node`, `~/.nvm/versions/node/*/bin/node` and
`~/.fnm/node-versions/*/installation/bin/node`). A candidate that exists but is older than 24
is skipped, so an old system node on `PATH` no longer hides a supported one in a version
manager. The Xcode GUI starts the phase with a minimal `PATH`, and the CI path sets `node` on
`PATH`; both now work. To force a particular node, set `NODE_BINARY` to its absolute path
(for example `/opt/homebrew/bin/node`) in the scheme or the build setting. A missing or
unsupported Node.js fails the build with a message that names this fix.

### 10.3 The history window and the in-flight accounting (#1410)

- **The creation bound reaches the re-run execution window.** GitHub allows a run to be
  re-run for 30 days after it was created, and the re-run's jobs can finish after the month
  starts, so a run created just before the old bound could still hold macOS minutes of the
  current month and was never read. The bound now reaches the 30-day re-run window plus the
  longest a re-run can still be executing: GitHub fails a job that waits in the queue more than
  24 hours, and the job then runs for at most its own timeout (45 minutes, passed from the
  guard's configuration). The bound is therefore `cycleStart − 30 days − 24 hours − job
  timeout` and does not use the guard's 120-minute lease, which is a reason to reclaim a
  reservation and says nothing about when a job can end. A run created before this bound
  cannot hold minutes of the current month, so the bound never lowers the count. It costs
  about 70 extra runs (one day) at the measured volume.
- **An unfinished run stays visible whatever its last update.** The read kept only runs
  updated since the cycle start, so a run still queued or running at midnight, whose last
  update was before it, was dropped while its jobs were still consuming minutes. A run that
  is not `completed` (or has no status) is now always read; only a completed run is
  filtered by its update time.
- **Mixed re-run timestamps are checked before the "completed before the cycle" shortcut.**
  A re-run's job entry carries the new attempt's start with the old attempt's completion, so
  `completed_at` can precede both `started_at` and the cycle start while the job runs inside
  the cycle. Such an entry is charged the part of `started_at + job timeout` that falls inside
  the cycle (at most the timeout, and nothing when even the latest possible end is before the
  cycle). A completion before the cycle still decides first when the stamps are consistent or
  the start is unknown.
- **The paged history is checked for completeness.** The run list and each job list report
  `total_count`. A read of more than one page without it is refused; a run list whose total
  shrank between pages (a deleted run can shift later runs onto an already-read page) is
  refused; a job list whose total changed, or whose collected jobs do not add up to the total,
  is refused. Runs and jobs are de-duplicated by id, because a new run shifts the pages the
  other way and shows an item twice. **Limit:** GitHub offers no snapshot of a paged list, so a
  run that is deleted and another that is created between two page reads leave the total
  unchanged and cannot be detected; the guard would then miss that one run. Alternative E
  accepts refusal rather than a proof of completeness, so this residual window is recorded
  here, and the ledger of alternative A is what closes it.
- **A job whose known completion precedes the cycle is charged nothing.** A previous
  attempt of a re-run has no usable start time but a completion time from before the cycle,
  and charging it the full timeout exhausted the allowance for minutes that were never
  billable in the current month. The known completion decides first; the timeout fallback
  stays for a job whose current-cycle usage is genuinely unknown.
- **An unfinished job keeps its charge past the lease.** A job with no terminal result was
  dropped once its timestamp was older than the lease. Lease expiry is a reason to reclaim
  a reservation, not evidence that the job consumed nothing, so every unfinished macOS job
  without a live reservation is charged the job timeout.
- **The guard test suites are split by module, but three are still over 400 lines.** The
  accounting, admission, runner scanner, slots, timestamps, history, pagination and Node
  selection suites each have their own file. `macos-guard.test.mjs` (444 lines),
  `macos-guard-accounting.test.mjs` (424) and `macos-guard-workflow.test.mjs` (423) are
  still above the 400-line limit and are left as they are in this correction.

### 10.4 The runner selector has to state the operating system (#1411)

The scanner accepted any well-formed runner label that did not contain `macos`. A
self-hosted label is defined by the administrator, so a label that says nothing about the
operating system can resolve to a Mac, and that job's minutes are outside the guard's
history. The scanner now accepts only the approved GitHub-hosted labels
(`ubuntu-latest`, `ubuntu-24.04`, `ubuntu-22.04`, `windows-latest`, `windows-2025`,
`windows-2022`) and refuses every other well-formed label — `self-hosted`, an
administrator-defined name, a larger runner — with a message that names the label. It also
refuses a label that names macOS or is a `${{ }}` expression, a selector that combines labels
of different operating systems, and any selector form it cannot read. `mobile.yml`, the one
workflow allowed to hold macOS jobs, is not scanned. A refused workflow costs one
rewrite of its `runs-on`; a wrongly accepted one would let macOS minutes through
unaccounted. The repository's own workflows use `ubuntu-24.04` and `ubuntu-latest` and stay
green.

This is a narrowing of what the scanner accepts, and it is the same shape as decision 6's
rule that macOS runners are allowed only in `mobile.yml`: a runner whose operating system
is not evidenced is refused rather than assumed.

## 11. The second consolidated review correction on #1435 (2026-11-30)

The owner decision (alternative E), the allowance, the slots, the permissions, the mixed
timestamp rule, Stage B and the workflow scanner are unchanged. Only these points change.

- **The admission tracks the exact generation of every claim.** A reservation the attempt
  creates records the commit it wrote; a reservation it re-uses records the commit the
  snapshot saw. The check after the claim requires each claimed slot to be held by the same
  owner at exactly that commit, so a re-used reservation that moved after the snapshot is
  refused (before, any slot of the same owner passed whatever its commit).
- **A refusal releases only what this attempt created.** The release is a compare-and-swap
  from the commit the attempt wrote, through the same fast-forward move as every other slot
  write. A re-used reservation is never released, and a ref that was replaced or moved after
  the attempt created it is left as it is (the release sees a conflict and stops). The release
  no longer re-reads the slots to find "the slot of this owner".
- **A re-used reservation must still cover the job.** An owner that holds a live slot re-uses
  it only when the lease left is at least the job timeout, the rule `accept` already applies.
  A shorter lease is refused, never extended and never replaced by a second slot. The check runs
  at the claim and again at the verification, with the time read again then (not the time of
  the snapshot), because the history read can take minutes.
- **A run id is validated before it is de-duplicated.** The run list is de-duplicated by id, so
  a missing, zero, negative, fractional, string or unsafe id would have merged two different
  runs under one key and dropped one from the count. Any run whose id is not a positive safe
  integer now refuses the whole read.
- **The `changes` job runs the guard scripts on the repository's Node.js.** It now sets up
  Node.js from `.nvmrc` (no `pnpm install`, no cache), as the other jobs do; its permissions
  stay read-only.
- **The Xcode phase test asserts which node ran.** The fake nodes now record their name only
  when they execute the check script (not the `-e` version probe), so the tests prove that an
  unsupported `PATH` node never runs it, that a supported `PATH` node wins over a known
  location, and that an absolute `NODE_BINARY` wins over `PATH`. A real `node` at
  `/usr/local/bin` or `/opt/homebrew/bin`, outside the test's control, is tried before the
  home directories, so the known-location case then expects that none of the fakes ran.

### 11.1 What alternative E does not cover

Alternative E accepts refusal at the measured volume. It is not a proof that the allowance
holds, and this addendum does not claim one. The known limits are:

- **Waits on prerequisites.** A job that waits for a prerequisite (the matrix, `needs`, a queue
  for a runner) is counted by its timeout while it waits. GitHub offers no way to know that a
  job will not run, and the guard does not shorten the wait or reorder jobs.
- **Environment approval.** A job held at a deployment environment's required approval is
  charged the same way and may sit there for a long time. The guard does not read or alter
  environment protection rules.
- **Deleted or reordered history.** A deleted run, a deleted job entry, a re-run that rewrites
  earlier entries, or a page list that shifts between two reads can hide minutes from one read.
  The total-count checks catch many of these and refuse; they cannot catch a deletion paired
  with a creation that leaves the total unchanged.
- **No extension of policy.** None of this changes the allowance, the slots or the permissions.
  The cumulative ledger of alternative A remains the prerequisite to making the repository
  private.

## 12. The third consolidated review correction on #1435 (2026-11-30)

The owner decision (alternative E), the allowance, the slots, the permissions, the mixed
timestamp rule, Stage B and the workflow scanner are unchanged. Only these points change.

- **A short last page of runs must add up.** The run list was accepted whenever a page held
  fewer than 100 runs. It now also requires the number of distinct run ids it saw to equal the
  total GitHub reported, and refuses otherwise: a page that shifted under the reader can repeat
  one run and skip another, which no longer passes as a complete read. The one exception is the
  intentional stop at the creation bound, where the older runs left unread cannot hold minutes
  inside the cycle, so no count is expected there. A single short page with no reported total is
  unchanged.
- **A job id is a positive safe integer.** A job id that is missing, zero, negative, fractional,
  a string or unsafe refuses the read, the same rule the run ids already follow.
- **Every claim must still cover the job, new or re-used.** The remaining-lease check at the
  verification now applies to a reservation this attempt just created as well, with the time
  read again then, because the history read can take minutes.
- **The rollback checks the ref before it writes.** To release a reservation it created, the
  attempt first reads the slot and proceeds only when the ref is still at the commit it wrote;
  otherwise it leaves the ref alone. The update itself is fast-forward only (`force: false`).
  This is not an atomic equality check, because the GitHub API has no compare-and-swap on the
  current ref value: a ref force-reset to an ancestor of that commit between the read and the
  update (through the API or `git push --force`, which needs write access to the repository)
  could still be overwritten. The guard does not claim atomic equality.
- **The `changes` job uses the same verified `setup-node` pin as the other jobs** in
  `mobile.yml` (the full commit SHA, `# v7`), instead of the moving `@v7` tag.
- **The Xcode phase test probes Node the same way the phase does.** A real `node` at
  `/usr/local/bin` or `/opt/homebrew/bin`, outside the test's control, now counts as present
  only when it reports a supported version (24 or newer), and never on Windows. An unsupported
  system `node` therefore no longer changes which fixture case runs.
