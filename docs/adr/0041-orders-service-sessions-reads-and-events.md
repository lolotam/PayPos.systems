# ADR-0041 — Orders service sessions: reads and events

Date: 2026-10-12. Status: Accepted technical design for spec 050, Phase 1 row 35a.
Owner decisions: SS-Q1b, SS-Q2–SS-Q11, Waleed, 2026-10-12, batch 13; D-56 and discount enforcement, 2026-10-03.
Related: ADR-0010, ADR-0018, ADR-0023, ADR-0035, ADR-0037; Phase 1 SPEC §§3–6/11.

## Context

Orders currently contains pure package domain functions only. Catalog and customers export controller/provider
wiring, but no session-specific readers. Staff exports several narrow readers, but no performer reader. Settings
already exports `readEffectiveDiscountLimit(tx, companyId, businessId, membershipId)` for PR 35 (spec 018 FR-006).

`module-map.md` §3 declares orders' `CatalogReaderPort`, `CustomerLookupPort` and `PerformerCheckPort` under
ADR-0010. Both §2/§6 and generated `module-map.yaml` nevertheless allow only `orders: [tenancy]`. The actual
`staff/persistence/schedule-context.adapter.ts` and `settings/persistence/discount-subject-reader.adapter.ts`
import provider modules' `index.ts`; these adapter imports count as module edges. A port interface alone does
not exempt its adapter from the map or the cycle check. Architecture §6.2 permits this outer-ring adapter;
the general §3.1 persistence restriction is not permission to read another module's tables directly.

SS-Q5 chooses half-up, including a rounded discount that then exceeds the limit. SS-Q6 chooses saving the other
lines and returning the offending line for editing. This design must also preserve the requested one transaction,
one outbox event for each successful recording, whereas SPEC §3/ADR-0010 originally describe a line event.

## Decision

### 1. Consumer-owned ports, provider-owned reads, explicit adapter edges

Orders defines transaction-bound interfaces in `orders/ports/`; their methods take business values, not `Tx`,
Zod, NestJS or another module's types. Its persistence transaction factory captures the caller's tenant `Tx`
and constructs these adapters. Each adapter imports only a provider's public `index.ts`, calls its narrow
read-only surface on that same transaction, and maps the result into an orders-owned DTO. No second connection,
`withTenant` nesting, HTTP call, cross-context join or synchronous cross-module write is introduced.

Concrete binding belongs to `orders/orders.module.ts`, following the repo's `catalogProviders` /
`customersProviders` function pattern; `apps/api/src/app.ts` mounts exported orders controllers/providers.
Do not introduce a different NestJS module style for this slice. Readers added to a provider live in its own
`queries/` or `persistence/`, with a public export; repositories/use cases and infrastructure types stay private.

| Orders port | Provider surface | Orders adapter under `persistence/` | Map status / decision |
|---|---|---|---|
| `CatalogReaderPort` | new catalog `readSessionServices` | `catalog-reader.adapter.ts` | Port declared by ADR-0010; add import orders → catalog and the symbol read |
| `CustomerLookupPort` | new customers `readSessionCustomer` | `customer-lookup.adapter.ts` | Port declared; add import orders → customers and the symbol read |
| `PerformerCheckPort` | new staff `readSessionPerformers` | `performer-check.adapter.ts` | Port declared; extend facts for SS-Q2/8; add import orders → staff and the symbol read |
| `DiscountLimitPort` | existing settings `readEffectiveDiscountLimit` | `discount-limit.adapter.ts` | New read port orders → settings; add import orders → settings and the symbol read |
| `SessionRecordAccessPort` | new identity `lockServiceSessionAccess`, `readServiceSessionAccess` | `session-record-access.adapter.ts` | New authorization read port orders → identity; add import orders → identity and both symbol reads |
| `SessionPlacePort` | existing tenancy `businessTimeZone`, `describeWorkspaces`; `packageSalePlace` added by the 2026-11-05 addendum below | `session-place.adapter.ts` | Import orders → tenancy already declared; add the port row and both symbol reads |

Catalog returns bounded batches of services in the confirmed business: list price, names, revision,
`FOLLOW_PLAN | ZERO | PCT | FIXED` rule and threshold flag. It reads `services`, not Phase 2 items/prices;
no tax/channel override is invented. The boundary maps all four rule kinds exhaustively (ADR-0035).
Customers confirms company-scoped existence and returns the name and already-masked phone only; orders
does not create/update customers or receive their full phone. This implements `exists` plus the write response's
display snapshot without importing `CustomerCreditPort` or granting general customer browsing.
Staff owns employee/branch/date eligibility, the persisted user link for the self rule, names and attendance/leave
facts for the session's day. `readSessionPerformers` takes `occurredAt`, business/branch and employee IDs; staff
derives the working day with its effective branch timezone and attendance `working_date` rules, and returns
eligibility/warning facts and persisted `employees.user_id` (nullable). Orders never needs the branch timezone.
No salary, passkey, phone, schedule or attendance write capability is exposed. Tenancy confirms the route
business/branch relationship and supplies only the business timezone for orders' accounting dates/window.

Settings remains the sole discount-limit resolver: active owner → UNLIMITED; personal limit (including zero)
→ business default → NOT_CONFIGURED. Orders enforces NOT_CONFIGURED as zero and refuses MEMBERSHIP_NOT_FOUND
with 403. It reads once per successful attempt, without cache, preserving spec 018's compatible SHARE locks and
fresh eligibility instant after lock waits. Orders does not reimplement owner/default resolution or query
identity/settings tables. The identity adapter only proves record authority and the recorder membership.

**Required map amendment in 35a:** §2 and §6 become
`orders: [tenancy, catalog, customers, staff, identity, settings]`; add the new §3 rows above and one `reads:`
entry per named symbol and adapter path. Generate YAML with `pnpm module-map:generate`; it has no `ports:` key.
This ADR authorizes each new edge; the 35a implementation (PR 178) makes those map edits together with the adapters.
For these orders adapters, this explicitly supersedes ADR-0010's “No import arrow is added” decision/consequence:
the provider public-read imports do require the five compile-time edges, despite consumer-owned port interfaces.
There is no providers → orders edge. For row 59b's already-declared reverse `customers → orders` runtime port,
bind the orders reader as an injected callback at the application root; its customer adapter must not import
orders and create an orders ↔ customers compile-time cycle. Likewise orders never imports commissions or
notifications. Cycle and map checks remain mandatory.

**Lock compatibility with shipped catalog:** `drizzle-service-transactions.ts` updates by locking the service
`FOR UPDATE`, then updating it and inserting its audit; audit/FK checks can acquire company/business/user
`FOR KEY SHARE` afterward. Creation inserts a new service (parent FK KEY SHARE), then its audit. These writers
do not acquire company/membership UPDATE locks. Orders uses claim → company SHARE → memberships SHARE in ID
order → per-session advisory lock (append only) → services SHARE in ID order → employees SHARE in ID order →
settings SHARE. Company SHARE is compatible with catalog's later FK KEY SHARE, so a catalog edit holding the
service can finish while orders waits for it; orders must never substitute company FOR UPDATE in this order.
No catalog writer requests orders' session advisory lock, employee or settings locks. Preserve this order on
both routes; test the actual service-edit/audit interleaving explicitly, not just sorting batch IDs.

### 2. Permission and recorder identity

Add `record:service-sessions:branch`, default to global system roles `owner`, `general_manager`,
`business_manager`, `branch_manager`, `cashier`. It is grantable through the existing role/personal ALLOW
mechanism; scope, DENY, expiry and active-owner handling follow current identity rules. Device/personal staff
authentication does not acquire this admin recording capability (SS-Q3: each receptionist's own admin login).

The actual AccessGuard returns scoped grants and memberships without IDs; it does **not** choose the discount
membership assumed by the old spec. The locked identity reader therefore resolves caller-owned, active
memberships covering this branch. An optional `recorder_membership_id` selects one, verified server-side;
if exactly one applies it is used automatically, otherwise return `SESSION_RECORDER_MEMBERSHIP_REQUIRED`
with only the caller's candidate IDs. Never select the highest discount limit or introduce scope precedence.
Authority still uses the existing union of grants and DENY semantics, not a client claim. Persist the selected
membership and actor, and pass that exact membership to settings. A foreign, inactive or out-of-reach selection
gets uniform 403. Recheck record permission and the orders feature inside the write transaction after waits.

SS-Q2's “own performance” means a performer whose persisted `employees.user_id` equals the current recorder's
user ID. Staff returns that nullable link; a pure orders domain function compares it and rejects the whole
request with `SESSION_PERFORMER_SELF_FORBIDDEN`, independently of role/limit, with unit tests for matching,
different and null links. An unlinked employee cannot be detected as the recorder; never infer identity from
names, phones or membership IDs. An owner who also performs is subject to the same rule, including on append.

### 3. Discount arithmetic stays local; money rounding and authority rounding differ

Orders owns its pure `effectiveDiscountBps` copy in `orders/domain/`, following ADR-0035's separate-context
validation precedent. Do not import identity's domain through its index or move this execution rule into
`packages/domain`. The shared kernel continues to provide Money and `roundKwd`, not RBAC/commission enums.
Keep matching data-only enforcement fixtures (zero list, above list, exact limit, fractional overflow,
maximum money) in both contexts; no cross-module test import of the other domain function.

For an entered percent, `discount = roundKwd(priceMills * BigInt(bps), 10000n)` — nearest mill, half-up
(SS-Q5 option 2). Store the amount; `net = price − discount`. For enforcement,
`ceil((listPrice − net) * 10000 / listPrice)` in integer arithmetic is used, with zero for list zero or
net ≥ list. Compare inclusively to the limit; **any fraction above it is refused** (D-56 / 2026-10-03).
Never clamp or round down a discount to make it fit. Thus 7.125 at 10% becomes discount 0.713, net 6.412,
effective 1001 bps and is rejected at a 1000-bps limit. Prices above list are allowed and audited.

### 4. Partial acceptance, with one atomic recording event

Validate the entire request's shape, scope, time, references, self rule and shares first. Only an otherwise valid
line's above-limit discount is a partial refusal. Partition into accepted/rejected lines in domain code.
If at least one is accepted, insert one session, all accepted lines/performers, their audits, **one outbox row**
and the replayable 201 response in one tenant transaction. The response has `outcome: COMPLETE | PARTIAL`,
`session` (accepted lines only), and `rejected_lines` with input index, service, attempted amounts, effective bps,
limit and bilingual error. Rejected lines have no persistent line ID, audit or event. Total sums only saved nets.
If all exceed the limit, return 422 with all line errors and roll back the claim; create no empty session.
Any other error or persistence failure rolls back every accepted effect. There are no per-line transactions.

The client keeps rejected drafts and removes saved lines from its editor. Retrying the original key/body replays
the entire 201, including its rejections. SS-Q6 option 2 preserves the **same visit**: 35a also provides
`POST /v1/businesses/:businessId/branches/:branchId/service-sessions/:sessionId/lines`. 35c sends only corrected
rejected drafts there with a **new** key; it never resubmits saved lines. The body contains `lines` and optional
`recorder_membership_id`; customer, branch, occurred_at, business_date/timezone and original recorder are inherited
from the persisted session and cannot be changed. A new service during that visit may use the same append route.

Only the original session recorder or a current holder of `record:service-sessions:branch` at that branch may
append, using an authenticated admin login with active branch-covering membership/orders feature and existing
DENY semantics. Original-recorder status is not permission to cross a tenant/branch or use an inactive membership.
Resolve the **appending actor's** membership/discount limit, apply the self rule to that actor, and require the
stored session business_date to remain within the first-of-previous-month back-dating window at the fresh append
instant. Check all references, performers at the original occurredAt, shares and fresh catalog/limit snapshots
as on creation. Limit to 20 persisted lines across the visit (cancelled lines still consume a slot); rejection
drafts consume none. Serialize appends with a tenant-qualified per-session transaction advisory lock, count and
allocate contiguous session ordinals under it; initial ordinals are also contiguous in accepted input order.
Keep request `input_index` separate. No session-row UPDATE grant is needed for this append-only operation.

Append returns 201 COMPLETE/PARTIAL with `session` (full persisted visit), `added_lines` and `rejected_lines`;
all-over-limit returns 422 without changing the visit or retaining a claim. Capacity overflow/any other error
rolls back the whole append. One tenant transaction inserts accepted lines/performers, audit, replay response
and exactly one `ServiceSessionLinesAdded` outbox event. Each new line records its appending actor/membership,
fresh recorded_at and late flag; session header identity/time/late remain unchanged. 35b's visit badge is the
header late flag OR any line late flag. Repeated PARTIAL corrections keep appending to this same session.

Both routes use `requestFingerprint` from `apps/api/src/shared/idempotency.ts` with method, route pattern,
query and canonical parsed body, and `params: {businessId, branchId, companyId, actorUserId, sessionId?}`.
Company/actor values come from `actorOf`, overriding any client values; omit absent sessionId. The helper hashes
canonical JSON with SHA-256, sorts object keys, retains array order and drops undefined values. Omitted
occurred_at stays omitted, rather than using a generated time in the hash. Use COMPANY-scoped operations
`record-service-session` / `append-service-session-lines`; a changed body/actor/route/selection with a committed
operation/key returns 422. The stock `@Idempotency` fingerprint alone does not include actor: validate its key
and recompute this actor-bound fingerprint in the thin HTTP adapter; add no hashing to a use case.

**Amend SPEC §3 / ADR-0010 for initial recording:** emit `ServiceSessionRecorded` once, containing an array of
the accepted full line snapshots formerly described as `ServiceLineChanged`, each `revision = 1`. No parallel
`ServiceLineChanged` or `ServiceCompleted` is emitted for those initial lines. Later repricing (35d), cancelling
(37) and performer changes (37b) retain `ServiceLineChanged` with the full line state and increasing revision.
This changes transport granularity, not the authoritative line identity or revision semantics.

The session event carries envelope schema version 1, session/business/branch/customer IDs, `occurred_at`,
`recorded_at`, stored `business_date`, business timezone snapshot, `late`, recorder user/membership, and
`lines[{line_id, session_id, service_id, branch_id, business_id, customer_id, status: ACTIVE, occurred_at,
recorded_at, business_date, late, recorded_by, recorded_by_membership_id, list_price, price, discount, net,
performers[{employee_id, share_bps}], rule_snapshot, counts_snapshot,
package: null, revision: 1}]`. All event monetary fields (`net`, list/entered prices, discount and
`rule_snapshot.FIXED`) are canonical KWD three-decimal strings, e.g. `"6.412"`, `"2.500"`, `"0.000"`, matching
ADR-0035 and shipped `SalaryChanged.amount`; consumers use `parseMoney`. Bigint mills stay internal only.
API money uses the same encoding. No customer phone, rejected drafts or notification recipients enter this event.
`ServiceSessionLinesAdded` uses the same schema-version-1 envelope with the original visit identity/date/timezone,
current append actor/membership/recorded_at/late and **only newly appended** full revision-1 line snapshots.
Line occurred_at is the visit's original time; line recorded_at is its own creation/append time. Existing lines
are never emitted again. Choose the distinct event because rows 50/59 must process new line inputs without
mistaking an append for creation or resetting the visit: 50 projects only added line × performer inputs, and
59 refreshes the same customer/business/day group and its performers, with no extra visit/rating request.
Declare all three event types with Arabic doc comments and contracts schemas; add both batch event rows
orders ⇒ commissions/customers (50/59), retaining the changed-line row for later writers.

Register `ServiceSessionRecorded` and `ServiceSessionLinesAdded` in worker `KNOWN_EVENT_TYPES` in 35a, even with zero consumers, following
the existing `SalaryChanged` precedent. Row 50 expands one envelope into line × performer inputs in one consumer
transaction, dedupes the parent `event_id`, and applies only newer per-line revisions under SPEC §6's statement
locks. A newer `ServiceLineChanged` arriving first must win over a delayed revision-1 recording snapshot.
Row 59 schedules per customer/business/day, not once per array element; row 59b still reads authoritative active
lines through `DaySessionsPort` at claim time. Neither consumer can count a recorded line twice.

### 5. Late bell uses the existing notification path in 35b

SS-Q11 includes the late badge/filter **and** an IN_APP bell notice per late saved session to the branch's
managers. 35a stores/emits `late`; 35b owns delivery alongside the day-list read. A worker orders consumer of
`ServiceSessionRecorded` reads active manager recipients through an orders-owned identity read port, following
ADR-0037's scope-covered `owner | general_manager | business_manager | branch_manager` recipients. It writes
`LateServiceSessionNoticeRequested` with event-supplied IN_APP recipients and the ar/en safe template parameters
in deduplicated groups of at most 100. Its consumed mark and all group events commit together under `withTenant`.
This keeps 35a's financial transaction to one event even when a branch has more than 100 managers.
The worker also consumes late `ServiceSessionLinesAdded` and dedupes notices by tenant/session across both
event types: a first late append can notify, but later appends never send another notice for that visit.

Declare orders ⇒ notifications for that notice event in 35b, plus its identity/tenancy symbol reads (the import
edges above already allow them). Notifications registers it in `NOTIFICATION_SOURCE_EVENTS`, uses
`notificationRequestConsumer` → `StoreInAppNotification`, and the existing admin inbox/bell; no provider send,
new bell infrastructure, direct notifications call or orders import of `packages/notifications`. The safe
template contains session/date/branch display information, no phone. 35b delivers once per persisted session,
never for each line or for an all-rejected request. The interim IN_APP rule follows ADR-0037 until row 62 owns
alert settings; row 62 must include this kind in individual/master disable controls.

### 6. Consumers that arrive later must recover earlier records

Marking a known event published with no consumer does not project it later automatically. Before relying on
row 50, run a controlled replay of retained recording/append/changed-line events to its consumer, or seed current
session/line/performer state through an orders-owned paged reader bound at the root. Do not let commissions
query orders tables directly. Live consumption and bootstrap share per-line revision guards; prove coverage
and convergence before opening the ADR-0012 approval gate. That gate's commission-relevant outbox count must
include `ServiceSessionRecorded`, `ServiceSessionLinesAdded` and `ServiceLineChanged`; transport publication alone does not prove
consumption. Never overwrite a newer projection with revision 1.

Row 59 similarly bootstraps customer/business/day groups with active lines; historical groups past their send
deadline are expired/cancelled, never sent retroactively. Opt-out and claim-time authoritative reads still apply.
35b must recover late sessions recorded between 35a and its rollout using replay to its new consumer; its
dedupe prevents duplicate bell notices. Keep a runbook count/checkpoint and tests for each recovery. Neither
dispatching with no consumer nor a successful 35a merge proves those later features complete.

## Addendum 2026-10-12 — 35b-2 late bell implementation

35b is split into 35b-1 (branch day read, blocked on SS-Q12) and independently implementable 35b-2
(late bell, settled by SS-Q11). This amendment authorizes only 35b-2; no read permission/default is added.
ADR-0037 supplies the interim IN_APP manager rule and safe-name fallback; ADR-0018 supplies database-only
notification storage and atomic consumer dedupe. Row 62 must include this kind in individual/master controls.

Worker orders owns `request-late-service-session-notice`, consuming both recording and append contracts with
stable consumer ID `orders.late-service-session-notice-v1`. Its transaction-bound recipient/place adapters call
`identity.branchManagerRecipients` and `tenancy.companyOpen` at
`apps/worker/src/modules/orders/persistence/branch-manager-recipients.adapter.ts`, and `tenancy.branchPlace` at
`apps/worker/src/modules/orders/persistence/branch-place.adapter.ts`. Existing import edges suffice; exact
read entries and consumer-owned ports are added to the map. No orders → notifications import is authorized.

The insert-only `late_service_session_notices` ledger has tenant/id PK, tenant/business/session FK, permanent
UNIQUE(company_id,session_id), source event provenance without an outbox FK, decision instant and nonnegative
recipient count. FORCE RLS and SELECT/INSERT-only application grants apply. INSERT ON CONFLICT DO NOTHING
chooses one winner across both input event types. Ledger, all stable recipient groups (≤100) and consumed mark
commit together; zero recipients commits an observable count of zero without an empty request event. Closed
companies are skipped. Memberships are sampled at processing time; recorder/performer managers remain eligible.

The new orders ⇒ notifications event `LateServiceSessionNoticeRequested` carries schema_version 1, session/
business/branch IDs, saved business date/timezone and IN_APP recipients (locale ar, late_service_session revision
1). Only branch_name_ar/branch_name_en/business_date enter safe_parameters; names reject phones (including
Arabic/separated digits), URLs and codes, falling back to safe English then translated generic branch labels.
Calendar dates receive explicit date validation, separate from display-name safety. Existing admin rendering
uses the viewer's ar/en locale. There is no send job, provider call, financial event change or realtime consumer.

Recovery pages retained recording and append events through the restricted dispatcher facade, with an explicit
company, UUID checkpoint and fixed upper bound. Original IDs are delivered to only this consumer through
application-role withTenant; publication metadata and existing consumed marks are preserved. No new grants or
application-role outbox SELECT are authorized. The runbook requires counts/coverage and all-replica rollout;
missing retained coverage stops recovery. Live delivery and replay converge through the permanent ledger.

## Addendum 2026-10-12 — 35b-1 branch day read

SS-Q12 (Waleed, 2026-10-12, option 1, batch 15) authorizes the independent
`read:service-sessions:branch`: default owner/general_manager/business_manager/branch_manager within scope,
explicitly grantable to any other human role. Reception without it retains recording; ordinary staff see only
their own services with manager-allowed columns and never customer phone. Row 57 owns that ordinary staff view.
Admin-only GET uses the existing guarded scope/DENY/expiry/feature rules and repeats them inside each page's
tenant transaction. `readServiceSessionReadAccess` is a new narrow identity export, called only through
`orders/persistence/session-read-access.adapter.ts`; existing record access and 35b-2 are unchanged.

Read-side `SessionDayAccess` callbacks are bound in orders.module.ts, reusing the existing session-place adapter
to prove business/branch ownership. The list SQL reads only orders tables, pages visits before nested aggregation,
uses saved names/amounts/warnings and emits no phone, limits or commission inputs. Late is header OR any saved
line; disjoint header-late/append-late arms allow the existing partial indexes. The versioned base64url cursor
binds company/business/branch/date/filter and preserves PostgreSQL microseconds. It never supplies authority.

## Addendum 2026-10-13 — 35c-1 shared discount money operations

`packages/domain/discount-money.ts` exports `lineNet(price, discount)` and `discountFromPercent(price, bps)`
through the package index so browser and API callers use one implementation. Money stays bigint mills within
numeric(14,3); prices/discounts are nonnegative, discount cannot exceed price, and percent is integer 0…10000 bps.
Percent discount uses `roundKwd` half-up once per line. Generic invalid money types raise TypeError; invalid
ranges/discounts/percent raise RangeError. Orders' existing wrappers map both to SESSION_DISCOUNT_INVALID;
sessionTotal keeps SESSION_TOTAL_TOO_LARGE for invalid nets or sum overflow. Recording behavior is unchanged.

This extraction does not move effectiveDiscountBps, authorizedDiscountAmounts, partitioning or limit resolution:
§3's authority ceiling remains orders-owned. Independent fixed numeric/error fixtures cover the shared helpers
and orders wrappers, including 7.125 × 10% = 0.713, net 6.412, effective 1001 bps at a 1000-bps limit.
No dependency, module arrow, contract, write path or event format changes.

## Consequences

35a creates no commission/rating/notification projection and has no statement-status read. It introduces narrow
provider read exports and five declared adapter import edges; these are deliberate additional files in catalog,
customers, staff and identity, not permission to refactor those modules. Changes to the map/events in the code PR
must cite this ADR, including the initial-event amendment to ADR-0010/SPEC §3. The design-only delivery changes
this ADR, spec 050 and its 35a plan; executable maps and phase-wide docs are synchronized in the implementation PR.

35b delivers late visibility and bells, 35c the admin reception screen, 35d audited price/discount editing (SS-Q10
option 2). Price edits do not land in 35a and need their own revision/concurrency and permission design. All owner
questions SS-Q1b, SS-Q2–SS-Q11 are answered by Waleed, and Abu Salem agreed with every pick on 2026-10-12
except SS-Q1b, which is pending his pick (addendum 2026-11-01).

## Addendum 2026-10-13 — 35c-2 own recording context

SS-Q13 (Waleed, 2026-10-12, option 1, batch 16) authorizes the limited recording-form reads under
record:service-sessions:branch alone. 35c-2 exposes only server generated_at, business_timezone,
caller-owned active branch-covering recorder_membership_ids, verified recorder_membership_id and discount_limit.
Multiple candidates without selection return null selection/limit; a sole candidate is selected automatically.
OWNER has null bps, PERSON/BUSINESS retain explicit zero, and NOT_CONFIGURED displays zero. Foreign,
inactive or out-of-scope selection is uniformly forbidden; no highest-limit choice or wider authority is added.

The orders query receives read callbacks at orders.module.ts, reusing sessionPlace and the public identity/settings
readers on one withTenant transaction. recording-context.adapter.ts calls readServiceSessionAccess and
readEffectiveDiscountLimit; its two exact symbol/path entries reuse already approved import/port arrows.
After settings' existing SHARE locks, identity authority/expiry/feature and active place are checked again at a
fresh injected instant. This is advisory; POST still resolves its own fresh context. No new table, grant,
write/event, service/performer picker or history access is added. Exact callback SQL gets EXPLAIN ANALYZE tests.

## Addendum 2026-10-13 — 35c-3 limited service options

SS-Q13 authorizes GET /service-options under record:service-sessions:branch alone, with selected company,
admin authentication, orders feature and active business/branch ownership rechecked on every page.
Catalog's public readSessionServiceOptions projects only id/name_ar/name_en/price/revision from services;
orders' session-service-options.adapter.ts calls it on the same tenant transaction through read-side callbacks.
This exact symbol/path read reuses the approved orders → catalog edge. 35c-3b applies SS-Q15 option 1: required
lang=ar|en orders by coalesce(name_<lang>,name_<other>) COLLATE "und-x-icu",id with opaque keyset pages (20/100).
Optional trimmed q (1–50, NUL rejected) uses ICU lower/LIKE on either name with literal percent/underscore/backslash.
The cursor binds lang, ICU-folded q hash and company/business/branch scope; malformed/mismatched input returns 400.
Shared persistence hash/codec and SQL normalization helpers from 35c-4 are reused and injected into catalog's query;
queries import no Node APIs. Existing services_company_business_id_key and scoped sorting remain EXPLAIN-tested. Price remains
canonical KWD text. No commission fields, catalog read grant, table/grant/migration, performer read or history
access is added. Both query paths have result-shape and exact SQL EXPLAIN ANALYZE coverage.

## Addendum 2026-10-13 — 35c-4 dated performer options

SS-Q13 authorizes GET /performer-options under record:service-sessions:branch alone with selected company,
admin authentication, orders feature and active business/branch ownership rechecked on every page.
Staff's persistence/session-readers.ts public reader resolves its branch working day through existing schedulingContext
and attendanceWorkingDate, then delegates to queries/session-performer-options.query.ts. Eligibility predicates
precede pagination: hire/contract boundaries inclusive, branch-link end exclusive, deleted employees excluded.
The public index composes the persistence readers with query callbacks; staff.module.ts remains Nest wiring.
Shared warning SQL feeds readSessionPerformers and the picker consumes it directly:
non-void OPEN/CLOSED/MISSED_OUT (including MANUAL)
and approved FULL_DAY/PARTIAL leave at the occurred day/instant. Warnings do not exclude eligible employees.
Only id/name_ar/name_en/not_clocked_in_warning/approved_leave_warning leave staff; no private HR or user link.
Orders binds callbacks through session-performer-options.adapter.ts on the same tenant transaction and declares
the exact public symbol/path read on its existing staff edge. SS-Q15 (Waleed, 2026-10-13, option 1) adds optional
trimmed 1–50-character case-insensitive literal name search. The reviewed ordering decision (PR 187) requires
lang=ar|en and global displayed-name,id keyset pages, default 20/max 100. The name uses
coalesce(name_<lang>,name_<other>) COLLATE "und-x-icu" for both sorting and keyset comparison, without lowercasing.
Search folds both names and trimmed q with PostgreSQL lower(... COLLATE "und-x-icu") and LIKE;
percent, underscore and backslash are escaped so search remains a literal substring.
Canonical base64url JSON carries the exact displayed name, id, lang, SHA-256 of the same ICU-folded q,
requested_at (canonical client instant), effective_at (the first page's normalized instant) and scope_hash
(SHA-256 of the canonical company/business/branch UUID tuple). Cross-scope replay refuses with 400.
Later pages require the same requested instant and retain effective_at for eligibility and partial-leave facts;
the branch civil date derives from effective_at instead of being carried separately.
strict payload/encoding/binding checks refuse malformed or mismatched cursors with 400.
The performer q contract rejects NUL before PostgreSQL text normalization, returning 400.
Persistence owns the SHA-256/base64url cursor codec and injects it into the query; the query imports no Node APIs.
Orders injects the POST sessionTime rule through the read handler into the staff reader: the first of the previous month in business
timezone is inclusive; over 120 seconds ahead refuses with 400 and POST's time code. Tolerated future input
normalizes once to the injected server clock before staff reads warning facts. Cursor replay rechecks effective_at
against the current recording window but keeps that instant unchanged. Existing indexes and the scoped sort are EXPLAIN-tested;
no new table, grant or migration. POST still refreshes its own facts. Both queries have shape/EXPLAIN coverage.

## Addendum 2026-10-16 — 35d edit event and bell

The edit of a saved line's price/discount reuses `ServiceLineChanged` with an additive optional `change` block and
rings the branch's managers through a worker `orders` consumer and a new `ServiceLineEditNoticeRequested` event
(ED-Q6, issue #189). The decision, the rejected alternatives and the reason the new `orders → notifications` event
arrow is allowed are in [ADR-0044](0044-service-line-price-edit-event-and-bell.md); the plan is `plan-35d.md`.

## Addendum 2026-11-05 — 43-2 the serving branch's effective timezone

Row 43-2 redeems a package session inside a recorded visit (spec 058, plan `plan-43-2.md`).

ADR-0041 §1 said "Tenancy confirms the route business/branch relationship and supplies only the
business timezone for orders' accounting dates/window" and "Orders never needs the branch
timezone". **That sentence no longer holds for package redemptions.** The package's expiry is
compared against the visit's local date **in the serving branch's timezone** (owner answer
PK-Q7), not the business timezone: a branch may sit in its own region, and the visit's day is
the day where the service was performed. The business timezone still owns the accounting date
(`business_date`), the recording window and the event's `business_timezone` snapshot, so the two
are deliberately different readings and are both kept.

**Decision.** Tenancy grows one narrow read, `packageSalePlace(tx, companyId, businessId,
branchId)`, returning `COALESCE(b.timezone, bu.timezone)` — the branch's effective timezone, or
the business one when the branch has no region of its own. It reuses the shape of the existing
`activeBusinessTimeZone` read: it proves the company is not deleted, the business belongs to it,
the branch belongs to that business and the branch is active, and it returns `null` otherwise.
`SessionPlacePort` keeps `read()` (the business timezone, as before) and grows a second,
separate read, `branchTimezone()`, for the branch's effective timezone. They are not merged on
purpose: the business timezone is read on every visit, while the branch's is read **only when
the request carries a package draft and only after the redemption locks**, so a paid visit pays
no query for a fact it does not need, and a package visit never decides the expiry on a reading
taken before a lock wait.

**Map amendment.** §6 gains one `reads:` row:

```
- orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/session-place.adapter.ts
```

The import edge `orders → tenancy` was already declared; this ADR authorizes the **named
symbol read** and the adapter that binds it, following the same pattern as the
`SessionPlacePort` row in §1. `pnpm module-map:generate` writes the matching YAML.

**Rejected alternatives.** (1) Reuse the business timezone for the expiry: it refuses a valid
visit for a branch in another region near midnight, which is the defect Astra's review of the
43-2 plan found. (2) Let orders read the `branches` table itself: that breaks the module map and
gives orders a second source of branch facts. (3) Let the client send the local date: the client
is not trusted to decide validity. The branch's effective timezone is the only reading the
server can derive and defend.

**Consequences.** The query is small, indexed on the branch primary key, and carries a
result-shape test plus an `EXPLAIN ANALYZE` assertion (CLAUDE.md §9). `activeBusinessTimeZone`
keeps its shared meaning and its other callers; no other port changes.

## Addendum 2026-11-01 — SS-Q1b

Batch 1 (staff salary) and batch 13 (row 35, service session) both used the id SS-Q1. On 2026-11-01 Waleed
approved renaming the batch-13 question to SS-Q1b; the decisions site was changed the same day. No pick by
Abu Salem is recorded for SS-Q1b: his only SS-Q1 note is dated 2026-10-08 and reviews the salary question, so
the earlier statement that he agreed with every pick on 2026-10-12 does not cover SS-Q1b. SS-Q1b is pending his
pick. Per CLAUDE.md §1 5b, work keeps following Waleed's answer; if Abu Salem later differs, his pick binds and
becomes a follow-up. SS-Q2–SS-Q11 are unchanged.

## Addendum 2026-11-07 — 57-2a own tips read context

**Decision and scope.** Spec 060's manager-approved 57-2a slice exposes only the
complete own tips read. Its consumer-owned `OwnWorkReads` context is implemented
by `orders/persistence/own-work-context.adapter.ts` through public module indexes.
The existing macro import arrows orders → staff, identity and tenancy remain;
the exact symbol/path dependencies below are explicitly recorded for this slice.

| Provider | Public read | Facts supplied to the orders-owned adapter |
|---|---|---|
| staff | `readOwnEmployee` | caller-linked eligible employee and active branch attachments |
| identity | `readOwnServiceSessionsAccess` | live membership, feature and own permission for eligible authority branches |
| tenancy | `describeWorkspaces` | tenant/business ownership and active branches for live authority |
| tenancy | `activeBusinessTimeZone` | effective timezone for the live business/authority branch |

All four module-map reads point to
`apps/api/src/modules/orders/persistence/own-work-context.adapter.ts`. Providers
own their SQL and receive the caller's transaction; employee and identity checks
use the same sampled clock. No nested transaction, deep import, cross-context SQL
join or worker-to-API edge is introduced. Composition injects pure domain callbacks
for the month window and monthly bigint totals; queries do not import domain code.

**Rationale and consequences.** Reusing recording/attendance permission readers
would conflate distinct permissions, so the two own readers expose only facts
needed by the tips path. Orders does not duplicate staff/identity SQL or expose a
generic repository. Current device branch proves authority but does not narrow
historical tips in the authorized business. HIDDEN still performs authority and
window checks before returning only month/status without tip SQL or aggregation.
The added public exports and exact module-map entries require boundary/map checks,
real eligible tenant/business isolation and historical-transfer tests, plus the
query/materialisation/aggregation benchmark. Existing tests supply those proofs;
this record does not claim CI success or waive fresh-head review. No write/table,
migration, service-lines endpoint or B query design is authorized by this addendum.

## Addendum 2026-11-18 — 42 package-sale picker reads

Spec 058 row 42 authorizes exactly these four consumer-adapter/public-reader pairs; no other read is granted.

| Consumer adapter under `persistence/` | Provider public reader |
|---|---|
| `orders/package-sale-context.adapter.ts` | `identity.readPackageSaleAccess` |
| `orders/package-sale-context.adapter.ts` | `tenancy.packageSalePlace` |
| `orders/package-sale-context.adapter.ts` | `staff.readSessionPerformerOptions` |
| `catalog/package-sale-place.adapter.ts` | `tenancy.packageSalePlace` |

Each reader uses the caller's existing `withTenant` transaction: no nested transaction, second connection, cross-context join, or write. Orders composes authority, place, and seller facts on that transaction; catalog proves place before catalog-only SQL.

Consequences: providers own their SQL and minimal projections, while consumers own the adapters. Existing macro imports suffice; sale authority and POST/worker rechecks stay unchanged, with boundary/map/cycle and tenant-isolation tests mandatory.

## Addendum 2026-11-28 — PP-286 T-3 (#452 item 1) persisted session rating_request_day

Owner decision PP-286 T-3 (`docs/owner-decisions.ar.md`, #452 item 1) requires each service session's
`rating_request_day` to be stored on first calculation and reused by scheduling, bootstrap, and claiming so later
opening-hour edits do not move an already-visited day or duplicate a sent rating request.

**Decision.** Add nullable `date` column `service_sessions.rating_request_day`, column privilege
`GRANT UPDATE (rating_request_day) ON service_sessions TO pospay_app`, and `SECURITY INVOKER` trigger
`enforce_service_session_rating_request_day_set_once()` (`SET search_path = pg_catalog, pg_temp`) refusing clears
to `NULL` or edits once set. Keep `orders/queries/day-sessions.query.ts` read-only by placing
`readSessionRequestDay` and `readSessionRecordedAt` there and placing `assignSessionRequestDay` in
`orders/persistence/session-request-day.writer.ts` (atomic `COALESCE(rating_request_day, ...)` failing on 0-row
or tenant mismatch with `SERVICE_SESSION_NOT_FOUND`). `orders/index.ts` exposes them through `daySessionsReader`,
which is callback-injected into `customers` via `DaySessionsPort` at the worker composition roots
(`bootstrap-rating-requests.ts`, `recover-rating-claims.ts`, `business-consumers.ts` via `main.ts`) without adding
any `customers → orders` compile-time import edge.

**Concurrency invariant.** Scheduling reads `readRequestDay` (without locking `service_sessions`) before
acquiring the `rating_requests` row lock, writes `service_sessions.rating_request_day` only after holding that
`rating_requests` lock (or when no `rating_requests` row is inserted), and `resolveUnassignedSessions` / `assignPendingSessionDays` / `assignMissingDayLines` (applied cleanly with `withAssignedRequestDays`) only fill missing
`rating_request_day` values for eligible sessions whose resolved day equals the locked request's `day`, sorted in
canonical `sessionId` order. Both scheduling and claiming therefore lock `rating_requests` before writing
`service_sessions` and never steal adjacent-day sessions across the 74-hour lookup window.

**Addendum 2026-11-29 — PP-286 T-3 corrective pass (MergePilot findings 1-7).**

*First calculated day.* The triggering visit's first calculated day is persisted even when the visit is too
late to schedule or carries no active line: eligibility for scheduling is a separate decision from the day's
identity, so a late or empty visit keeps the day it was first resolved to and is never re-derived onto another
day after a later opening-hours edit. The trigger joins the same canonical first-assignment batch as the other
same-day visits — ascending `sessionId`, one write per visit under the same lock order — so a late trigger
behind an already `SCHEDULED` (or revivable) request is stamped with the day that request's day state won on,
with the trusted recording cutoff of the trigger's own branch and no cutoff borrowed from another branch.

*Recording cutoff.* `isLateEntry` never uses the recording timestamp as its own cutoff. The historical
recording cutoff comes from the request's persisted schedule (`send_deadline`, else `due_at` plus the
recording grace) and stays scoped to the request's own branch: a branch's cutoff is never applied to another
branch's visit. The cutoff therefore proves a timing bound instead of waiving the lateness test.

*Legacy overnight recovery.* `isCoveredByPreviousDayOvernightRequest` requires trustworthy evidence before it
overrides a visit's computed day: a claimed request proves coverage only for a visit recorded at or before
`claimed_at`; an unclaimed request proves coverage only when its stored `due_at` is not capped at the close
(so the request's scheduling instant is known) and the visit was **recorded** no later than that instant. A capped
due time on an unclaimed request, or a generic `updated_at` that unrelated transitions can bump, proves
nothing: such a visit keeps its own computed day. The locked recheck applies the same eligible-status
predicate as the initial lookup, so a cancelled previous-day request fails the recheck and the day is
resolved again in a fresh transaction.

*Backfill.* The `0274` data step never attaches a visit recorded after the claim, and never infers a
current-day assignment from a previous-day claim alone; when neither request proves the visit, the session
stays unstamped and resolves conservatively at runtime (a visit recorded before the cutover stays unresolved for
good — see the 2026-11-29 addendum). The step mirrors the live overnight rule rather than
approximating it: the request must belong to the visit's own branch and carry a stored deadline; a claimed
request proves coverage only for a visit recorded at or before `claimed_at`, while an unclaimed request proves
coverage only when its stored `due_at` is not capped at the close and the visit was **recorded** no later than
that instant. A capped due time on an unclaimed request proves nothing, so such a visit keeps its own computed day.
Cancelled requests are no evidence at all: the step loads only `SENT`, `SENDING` and `SCHEDULED` requests, so a
cancelled previous-day or current-day request can neither prove a day nor furnish a bound. A claimed
*current-day* request is no proof of the visit's day either: the claim shows only that the visit was recorded
before the claim, while the same branch-day rule excluded overnight-tail visits from that request's day state.
A visit in the previous day's overnight tail therefore stays unstamped instead of being stamped with the next
civil day.

**Addendum 2026-11-29 — PP-286 T-3 per-visit trusted recording cutoff (`service_sessions.rating_recorded_cutoff`).**

The request-wide recording cutoff above is scoped to the request's own branch, and the request stores the branch of
the day's *latest* visit. Two branches can therefore share one rating day while only one of them keeps a usable
bound, and a reschedule that clears `send_deadline` erases the bound the claim still needs. The cutoff is therefore
frozen on the visit itself.

**Decision.** Add nullable `timestamptz` column `service_sessions.rating_recorded_cutoff`, column privilege
`GRANT UPDATE (rating_recorded_cutoff) ON service_sessions TO pospay_app`, and `SECURITY INVOKER` trigger
`enforce_service_session_rating_recorded_cutoff_set_once()` (`SET search_path = pg_catalog, pg_temp`) on
`BEFORE INSERT OR UPDATE OF rating_recorded_cutoff`. The trigger allows the cutoff only in the same statement that
sets `rating_request_day` for the first time (`OLD.rating_request_day IS NULL AND NEW.rating_request_day IS NOT
NULL`), refuses it without a request day (`requires rating_request_day`), and refuses any later change or clear
(`is immutable once set`). `0273` and `0274` are amended in place: neither was ever applied to a shared
environment and the manager approved the amendment without a new migration number.

**Atomicity and first writer.** `assignSessionRequestDay` (`orders/persistence/session-request-day.writer.ts`) writes
the day and the cutoff in one statement, conditioned on `rating_request_day IS NULL`, so an already stamped visit
is never rewritten, fires no trigger and creates no new row version. The
cutoff is therefore set with the first day assignment and never after it, and when the statement returns no row —
a lost race or an already stamped visit — the winning pair is read back through a separate tenant-scoped `SELECT`,
so the first writer wins a race and the loser reads the winner's day and cutoff back.

**Trusted cutoff of the visit's own branch.** `trustedRecordedCutoff(day, timeZone, openingHours)` (in
`customers/domain/late-entry.ts`) returns the branch's own last known close for that request day plus the thirty
minute recording grace, or `null` when the branch has no known close for that day. Scheduling and claiming compute
it from the *visit's* branch schedule (`BranchScheduleHoursPort`), never from the request row's schedule, so a
visit is never judged against another branch's deadline. `customers/domain/sessions-of-day.ts` reads the stored
cutoff from `ActiveLine.ratingRecordedCutoff` and applies it to that visit only; it is never derived from the
recording timestamp and never borrowed from another branch. A `NULL` cutoff grants no additional eligibility: the
visit falls back to the current hours and to the branch-scoped request cutoff alone.

**Legacy backfill.** The `0274` data step writes the cutoff only with evidence, and the evidence is a persisted
artifact rather than present-day hours: the cutoff is the `send_deadline` stored on the request that proved the
visit's day, and only when that request belongs to the *visit's own* branch. A request of another branch proves
the day but not the bound, a request with no stored deadline proves neither, and the branch's present-day
`opening_hours` prove nothing about a visit that already happened — so the cutoff stays `NULL` and grants no
eligibility. An unstamped visit keeps both day and cutoff `NULL`. The cutoff is written in the same bulk
statement as the day, so the backfill never creates a cutoff without a day.

**No new index.** No query filters on `rating_recorded_cutoff`; it is read only for sessions already selected by
the existing day-state queries, so no index is added.

**Addendum 2026-11-29 — PP-286 T-3 corrective pass 2 (MergePilot Kswz, Ksw3, Ksw6, Ksw-, KsxC).**

*Stored cutoff is authoritative.* `isLateEntry` compares the recording time against the visit's own stored
`rating_recorded_cutoff` alone whenever that cutoff is not null. The cutoff frozen on the visit when its request
day was pinned is the branch's historical bound, so neither the branch's present opening hours nor another
request's deadline may extend it: lengthening the hours after the pin no longer admits a late visit, and
clearing them no longer widens the day to the next local midnight. The request-scoped historical cutoff and the
current hours apply only to a visit that carries no stored cutoff, and a null cutoff still grants no additional eligibility.

*Inclusion evidence replaces due-time arithmetic.* An unclaimed request no longer proves coverage from its due
time alone. `isCoveredByPreviousDayOvernightRequest` and the `0274` data step now require the visit to have been
**recorded** at or before the request's scheduling instant — the latest session the request was computed from,
`due_at` minus the rating delay — and only when the stored `due_at` is not capped at the close. The visit's
occurrence time proves nothing: a visit first recorded after the request was computed was never part of that
request's day state, so a request may not absorb it. A claimed request keeps its own proof, the performer
snapshot taken at `claimed_at`. Where no such evidence exists a visit recorded after the cutover keeps its computed day
at runtime, while a pre-cutover visit stays unstamped and unresolved (2026-11-29 addendum), and the backfill leaves
its row unstamped.

*Genuine recovery carries the proven deadline.* When a legacy overnight recovery proves a visit's day with a
same-branch request, the first assignment stores that request's persisted `send_deadline` as the visit's
recording cutoff instead of a cutoff recomputed from the edited hours: the proven deadline is the bound that
made the visit eligible, so the next claim keeps the visit and its performers. The deadline is never taken from
`updated_at`, never from the recording timestamp, and never from another branch. The live overnight recovery
requires the **same branch** for the day and for the bound alike (`isCoveredByPreviousDayOvernightRequest` and
`resolveUnassignedDay` both refuse a request of another branch). The `0274` backfill is the one place where a
request of another branch may prove the **day** — its direct previous-day match is a customer-day proof, not an
overnight-tail one — but it never takes the **bound** from another branch either, so the cutoff stays empty.

*Ambiguous overnight stays unstamped in the backfill.* The `0274` data step distinguishes an ambiguous historical
overnight from a definite mismatch: when the previous day's request could have covered the visit but cannot prove
it (a capped due time, or an unclaimed request), the visit is not stamped with the next civil day on the
strength of the next request's timing. Its row stays unstamped: a visit recorded after the cutover resolves at
runtime with the branch's actual hours, and a visit recorded before the cutover stays without a day for good
(2026-11-29 addendum).

*Evidence reads lock the request rows.* The `0274` data step locks the candidate `rating_requests` rows it reads
as evidence (`FOR SHARE OF r`, ordered by `r.id`) before it locks any `service_sessions` row. The deadline it
writes is immutable, so it must not be read without a lock that keeps it stable, and the request-then-visit lock
order matches the live path, which also locks requests before sessions.

**Addendum 2026-11-29 — PP-286 T-3 pre-cutover cohort marker (`service_sessions.rating_pre_cutover`).**

The owner's answer (2026-11-29, «ما نبعتش للزيارة دي») settles what happens to a visit recorded before the cutover
whose request day no request proves: it stays without a stored day forever, gets no rating request, no attribution and
no performers, and no day is derived for it from the branch's present `opening_hours`. The live path could not
distinguish that visit from a live one on evidence alone — the only difference between them is when they were
recorded — so the distinction is carried by the row itself.

*The marker.* `0273` adds `service_sessions.rating_pre_cutover boolean NOT NULL DEFAULT true` and then, in the same
transaction, sets the column default to `false`. The rows that existed when `0273` ran keep the `true` default they
were given at `ADD COLUMN` time, and every row inserted afterwards takes the new `false` default. PostgreSQL keeps the
old default for the rows that already carry it, across `VACUUM FULL` and other rewrites, so the cohort does not drift.
The marker is sealed against updates by the `BEFORE UPDATE OF rating_pre_cutover` trigger
(`enforce_service_session_rating_pre_cutover_immutable`), and no runtime role holds `UPDATE` on the column at all: the
cohort of an existing visit is read, never written. An insert may still name the column, so the runtime's insert path —
which never names it, and takes the column default — is what keeps a new visit out of the old cohort. The runtime's only DML on the visit remains the column-level `UPDATE` on
`rating_request_day` and `rating_recorded_cutoff` that `0273` grants.

*One eligibility predicate.* A visit is eligible for rating scheduling when it is not a pre-cutover visit without a
stored day, which is exactly `(rating_pre_cutover = false OR rating_request_day IS NOT NULL)`. The predicate is
applied where the day state is read, so the three readers agree: the day-state query (`activeLines`) that feeds the
scheduler and the claim, the bootstrap page query (`sessionsSince`) and its coverage count (`countSince`). A pre-cutover
visit without a stored day therefore never enters a day's session set, never receives a computed day, and never
contributes performers to a rating request.

*The trigger path.* The scheduler reads the visit's stored state before it touches a request row
(`DaySessionsPort.readRequestDayState`, which returns the stored day and the cohort marker in one read). A
pre-cutover visit without a stored day ends the scheduling attempt there with `PRE_CUTOVER_UNRESOLVED`: no request row
is locked or created, no day is computed from the present hours, and no cutoff is taken from any branch. A pre-cutover
visit whose day the backfill proved keeps its stored day and is scheduled on it exactly like any other visit, and a
visit recorded after the cutover is unaffected even when its own occurrence is backdated.

*The writer is the second line of defence.* `assignSessionRequestDay` conditions its update on
`rating_pre_cutover = false` and returns `PRE_CUTOVER_UNRESOLVED` when the visit has no stored day, so a
runtime call can never stamp a pre-cutover visit. The scheduler and the claim drop such a visit from the day's session
set instead of treating it as an unassigned one, so a refused write never turns into a day derived from the present
hours. The `0274` backfill writes the proven day and its cutoff in its own bulk statement and is not affected by this
guard; it only touches the pre-cutover cohort (`rating_pre_cutover = true`), so a visit recorded between the two
migrations is left to the runtime rules.

*The outcome is counted, not swallowed.* `PRE_CUTOVER_UNRESOLVED` is a decision the operator has to be able to see, so
it is counted where it actually happens — on the writer's fallback path, when the separate scoped read finds the visit
still without a stored day — and the count is carried out of the use case as an aggregate number with no identity in
it: no company, no customer, no session, no row. The live consumer logs the running total and the bootstrap prints it in
its summary line. The counting happens in the composition path, never inside the pure domain helper that recognises the
cohort, and nothing about a rejected visit is written to a log line that could identify it.

*Deployment.* `0273` and `0274` ship together: both run in the same `migrate` step of the DEP-1 pipeline before the
upgraded worker starts, and `0273` alone is never deployed. The marker only means "before the cutover" if the cohort
was sealed before any new visit could be recorded, and the backfill that proves the old days must have run before the
upgraded worker reads the day state. The owner's card of 2026-12-02 (~01:40 Kuwait, «Drain كامل (المقترح)»,
staging only) settles the cutover order: the in-flight rating consumers are drained, every old worker replica is
verified stopped, a fresh PP-129 snapshot is taken, then `0273` and `0274` run in one and the same `migrate` step, and
only then does the new worker start. The old worker stays stopped for the whole window, because it would otherwise keep
writing request rows that the backfill has already read as evidence.

**Addendum 2026-12-02 — PP-286 T-3 fix round: the `0274` backfill proves a visit only from persisted history.**

The published backfill still inferred an assignment from timing that the live path refuses to infer. The corrections
below keep the two paths in step; they change no schema, no grant and no trigger.

*Proof comes from the stored close, not from the current hours.* Every same-branch overnight match now applies the
persisted historical close (`send_deadline` minus the recording grace) and the persisted minimum due time: a visit that
occurred at or after the request's own close is not covered by that request, even when it occurred before the stored
`send_deadline`, and the minimum due time applies to the direct match as well as to the overnight fallback. The current
branch hours never widen a match.

*Coverage proof applies to the current-day request too.* A current-day candidate needs the same coverage proof the
live path uses: a claimed request proves coverage only for a visit recorded at or before `claimed_at`, an unclaimed
request only when its stored `due_at` is not capped at the close and the visit was **recorded** no later than the
request's scheduling instant. A request with no stored deadline has no close and no scheduling instant, so it proves
nothing at all, claimed or not: the stored deadline is the only persisted bound the step can read, and without it
there is neither proof nor a cutoff.

*The same-day request accepts the thirty-minute recording grace.* A visit that occurred inside the grace after the
request's persisted close is still inside that request's day, so a claimed same-day request proves it. The overnight
tail stays protected: the tail belongs to the previous civil day, and a request whose persisted close crosses midnight
cannot prove a visit that falls in it.

*The current hours attribute nothing.* The branch's present hours no longer gate a match, in either direction. A
visit whose day is proved by a stored request keeps that day even when the hours were edited before the migration —
under the old rule an edited branch left such a proved visit unstamped for good, and the live path and the backfill
disagreed about the same visit. Conversely, hours that once favoured a day no request proves no longer give it one.
The day comes from the persisted request evidence alone, and the branch hours are not read by the step at all.

*Ambiguity is not mismatch.* The previous day's request vetoes a current-day attribution only while it could have
covered the visit. A request claimed before the visit was recorded cannot have covered it, so the veto is not a veto:
the current-day request that independently proves the visit keeps it. The veto does not depend on the branch: a request
of another branch can still have covered the visit, so it keeps the day ambiguous, while the bound is never taken from
another branch in any case.

*Two proofs leave the visit unstamped.* The step pins one day per visit, so a visit whose stored evidence supports two
different days keeps both `rating_request_day` and `rating_recorded_cutoff` `NULL` instead of one of the two days. A
current-day request that proves the visit is such a competing proof whether it is claimed or unclaimed: while the
previous day's request pins the previous civil day, the current-day request would pin the current one, so neither is
pinned and the visit is counted as ambiguous. The claim is not the test — the stored coverage proof is — so an
unclaimed current-day request that proves coverage competes exactly like a claimed one. A current-day request with no
stored deadline proves nothing and therefore never competes.

*Bounded request locks.* The backfill locks only the request rows it reads as evidence, and it now reads only the
`(business_id, customer_id, business_date)` keys the batch actually needs — two candidate dates per visit. A backdated
outlier no longer drags years of unrelated requests into one transaction, and the lock no longer blocks the running
worker's request updates beyond the batch. The lock order stays request-then-session, matching the live path.

*Deterministic lock proof.* The concurrency regression test now uses a separate connection for the concurrent deadline
change, observes the blocked evidence read in `pg_stat_activity` with a bounded wait instead of a fixed sleep, and
releases the gate and closes the connection in `finally`. It therefore fails when the request lock is removed, and it
never strands the owner transaction when the assertion fails. The observer is scoped to the test's own database
(`datname = current_database()`), excludes its own backend, and waits for the expected statement, so a blocked
session of another worktree on the shared server can neither fail nor satisfy the assertion. The pre-`0273` write
path runs as the runtime role inside the tenant transaction, not as the migration owner, so the test proves that the
old application can still write on the migrated schema.

*Every visit that stays without a stored day is counted.* The step prints one aggregate line with the number of
visits that no request proves and the number that stay ambiguous, both without any identity: no company, no customer,
no session, no row. The runbook records the line, so an operator can see the shape of the backfill without reading a
single visit.

*Old-worker compatibility.* The `0273` schema is additive: the pre-`0273` write path still commits on the migrated
schema, because the new columns are nullable or defaulted, no runtime role gained a DML privilege on them, and the
set-once triggers fire only on the columns they guard. A visit written by the old worker after the migration takes the
`rating_pre_cutover = false` default, so it is a live visit for the upgraded worker, and the `0274` backfill leaves it
alone because it only touches the pre-cutover cohort. The regression test exercises that write path against the
migrated schema, and against a held `ACCESS EXCLUSIVE` lock, to show that an old write waits for the migration and
commits after it.

*Deployment and the drain decision.* The DEP-1 procedure keeps the old worker running through `migrate` and until
the new image is recreated in staging and production, which is compatible with the schema but not with the evidence:
the old worker can still change the request rows the backfill reads, and it ignores the days the backfill pinned. The
owner's card of 2026-12-02 (~01:40 Kuwait, «Drain كامل (المقترح)», staging only) decides that window: the rating
consumers are drained before the migration and stay paused until the upgraded worker takes over. The order itself
(drain, every old replica verified stopped, a fresh PP-129 snapshot, `0273` and `0274` in one `migrate`, then the new
worker) is recorded in `docs/specs/060-ratings-and-staff-app/owner-questions.ar.md` and in `docs/runbook.md`.
