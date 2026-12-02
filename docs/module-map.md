# docs/module-map.md — the declared dependency graph

> **This file is executable documentation.** A script compares the real import graph of
> `apps/api` and `apps/worker` against the tables below and **fails CI on any arrow that is
> not declared here** (`CLAUDE.md` §10, `CLAUDE.architecture.md` §10.3).
>
> Adding an arrow means editing this file, which means writing an ADR. That friction is the point.
>
> **Version:** M1.4 — 2026-10-05 (PR 23: staff clock-by-card reads one identity access helper and reuses employee-management access). M1.3 — 2026-10-04 (ADR-0031: staff reads files for employee documents). M1.2 — 2026-10-02 (ADR-0010). Derived from `06_Tech_Stack_Architecture_EN.md` §3.

---

## 1. There are three kinds of arrow — they are not interchangeable

| Kind       | What it looks like in code                                           | When to use it                                                                 | Cost                                                                                       |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| **Import** | `import { X } from '../tenancy'` — the module's `index.ts` only      | Shared _types_ and NestJS module wiring. Almost always `import type`.          | Creates a hard compile-time edge. Keep these to a minimum.                                 |
| **Port**   | Consumer defines `ports/<x>.port.ts`; an adapter implements it       | "I need an answer **now**" — a price, a credit limit, a membership             | Consumer-owned interface; provider-reading adapters declare their import edges (ADR-0041). |
| **Event**  | Producer appends to `outbox`; consumer has `events/handlers/on-*.ts` | "This **happened**, react to it" — the default for anything that changes state | Zero coupling. The producer does not know the consumer exists.                             |

**Rule of thumb:** if you are about to add an Import arrow, check whether it is really a Port (a read) or an Event (a write). Nine times out of ten it is.

---

## 2. Import arrows (compile-time edges) — the complete allowed list

Anything not in this table is a CI failure. Every arrow points **down** this list — `tenancy` is the root and imports nothing.

| Module          | May import            | Why                                                                            |
| --------------- | --------------------- | ------------------------------------------------------------------------------ |
| `tenancy`       | —                     | Root. Company / business / branch / plans.                                     |
| `identity`      | `tenancy`             | A membership is scoped to a company/business/branch.                           |
| `settings`      | `tenancy`, `identity` | Per-business config; identity adapter reads only (ADR-0023). |
| `files`         | `tenancy`             | Storage keys are `{companyId}/{businessId}/…`.                                 |
| `platform`      | `tenancy`             | Super-admin over tenants.                                                      |
| `catalog`       | `tenancy`             |                                                                                |
| `customers`     | `tenancy`, `settings`, `staff`, `identity` | `StaffColumnsPort` / `AlertRulesPort` adapters read settings' public reader only (ADR-0010 addendum 2026-10-21). The rating message reads the performer's first name from staff's public reader (ADR-0010 addendum 2026-10-31; ADR-0037 §4, spec 060 FR-B07).  The worker low-rating notice reads identity's public recipients readers and tenancy's place reads, and 61-2's API ratings reads use the same identity arrow (ADR-0010 addendum A-2, spec 060); no worker-to-API edge. |
| `expenses`      | `tenancy`             |                                                                                |
| `inventory`     | `tenancy`             |                                                                                |
| `staff`         | `tenancy`, `identity`, `files`, `settings` | An employee may be linked to a user; a document binds a verified file (ADR-0031). `StaffColumnsPort` / `AlertRulesPort` adapters read settings' public reader, and the staff `AlertRulesPort.roleHolders` adapter reads identity's scoped role holders (ADR-0010 addendum 2026-10-21; ADR-0040 addendum, 62-2b). |
| `realtime`      | `identity`            | Channel scope is resolved from the session.                                    |
| `notifications` | —                     | Deliberately root-level: it is a service, it knows nothing about the business. |
| `orders`        | `tenancy`, `catalog`, `customers`, `staff`, `identity`, `settings`, `files` | Consumer-owned ports call provider public readers on the same transaction (ADR-0041). |
| `payments`      | `tenancy`             | Order totals arrive by **port**.                                               |
| `cash`          | `identity`            | Payment tenders arrive by **port**.                                            |
| `appointments`  | `tenancy`             | Catalog / staff / customers arrive by **port**.                                |
| `commissions`   | `staff`, `settings`   | Order data arrives by **event** only. `StaffColumnsPort` / `AlertRulesPort` adapters read settings' public reader only (ADR-0010 addendum 2026-10-21). |
| `loyalty`       | `customers`           | Order data arrives by **event** only.                                          |
| `channels`      | `tenancy`             | Order and expense effects are **events**.                                      |
| `kitchen`       | —                     | Fed entirely by events from `orders`.                                          |
| `reporting`     | —                     | **Imports nothing.** Read-only SQL across contexts (§5).                       |

**Every module may import:** `packages/domain`, `packages/contracts`, `packages/db` (from `persistence/` and `queries/` only), `packages/observability`.
**Technical workbook surface (47-1b):** `packages/import-workbooks` owns bounded XLSX/ZIP/XML parsing. Only outer adapters and API shared compatibility facades import it; `domain/` and `use-cases/` cannot import it. Staff bounds and error mapping are unchanged.
**Only the owning module may import:** `packages/auth` (→ `identity`), `packages/payments` (→ `payments`), `packages/storage` (→ `files`), `packages/notifications` (→ `notifications`), `packages/documents` (→ `reporting`; the worker composition root `apps/worker/src/main.ts` wires it, and only `apps/worker/src/documents/` uses it), `packages/commissions-engine` (→ `commissions`, in `apps/api` and `apps/worker`; its root entry only. `apps/admin/src/commissions` may import the `/validation` entry point and nothing else, which the module-map check cannot see, so it is enforced by the ESLint scopes in `packages/config/eslint/boundaries.js` and `packages/config/eslint/index.js`, by `apps/admin/eslint.config.js` and by the package `exports`; the row is declared by 59-0, ADR-0054 §1), `packages/commissions-posting` (→ `commissions`, in `apps/api` and `apps/worker`; its root entry only, the commission correction step the period repair and the worker projectors share; it may itself import the engine's root entry, nothing else outside the commissions layers may — ADR-0054 §1 addendum, CS-Q46 = PP-205.1, PP-226).

Application composition roots (`apps/api/src/{app,main}.ts`, `apps/worker/src/{main,worker}.ts`) may wire
notifications and restricted auth facades for ADR-0019 staff OTP. This is wiring
only: identity/staff/customers still cannot import `packages/notifications`; worker notifications owns the adapter.
The platform phone-binding CLI root (`apps/api/scripts/bind-phone.ts`) injects the public phone-lock strategy into the audited auth facade; auth itself imports no notifications implementation.

ADR-0013 Part A: notification persistence alone uses the restricted global messaging DB facade
for intake, inbox maintenance and manual additions. API/worker main roots create that facade;
all other modules/packages are forbidden. Authorization uses the boolean function on its existing Tx.
ADR-0014 addendum: the email feedback class rides on the same notifications role through its own
facade (`createPlatformEmailDatabase`), wired only by the API/worker roots — the worker's email
capability root opens it for the reconciliation workers (spec 075 C2) — and reaching the three
global tables — hashes and identifiers only, no company and no tenant RLS. It is a second global
messaging intake, not a tenant write: no new module arrow, no tenant event and no dispatcher privilege.
ADR-0019 auth uses createStaffOtpDatabase only inside packages/auth; application code may not import that facade, including alias/namespace/re-export forms. API identity outer Redis/BullMQ adapters implement auth-owned OtpRates/OtpSender, binding id-only transport at the API root. Worker notifications defines OtpExecution and receives the narrow auth execution facade at the worker root; its OTP adapter owns transient rendering/Channel. These auth transport/ledger capabilities are separate from business cross-module writes: no tenant event, new dispatcher privilege or auth-internal import is permitted.

This adds no tenant exception, business import/write arrow, notifications → identity or staff → notifications.

---

## 3. Port arrows (consumer-owned runtime reads)

ADR-0041: orders' consumer-owned ports have explicit adapter import edges. They read provider-owned tables
through public functions on the caller's transaction; they do not join across contexts or call writes.
SessionPlacePort reads tenancy's business timezone and branch ownership; DiscountLimitPort reads settings'
effective discount limit; SessionRecordAccessPort reads identity's scoped authority and recorder memberships.
CustomerLookupPort also returns the name and already-masked phone. PerformerCheckPort includes dated
eligibility, persisted user links and attendance/leave warning facts. CatalogReaderPort snapshots all four
service rule kinds, list price, names, revision and threshold participation. These are ADR-0041's bounded reads.
The reverse customers → orders DaySessionsPort is bound by an injected callback at the application root;
customers must not import orders and introduce a compile-time cycle (ADR-0041).
Worker `files` reads whether a file is still the business logo through `lockBusinessLogoReference` in
`@pospay/db`, the same function the settings adapter calls. `files` does not import `settings` (ADR-0046, 27h-3).
Settings binds a logo by reading `documentFileFacts` from `files` through its own adapter (27h-4, ADR-0046).

Spec 060 57b-1's `OwnAttendanceReads` is a read-side interface beside the attendance
query. Its adapter reads the business/branch names and effective timezones through
`describeWorkspaces`, the business timezone through `activeBusinessTimeZone`, and
live own authority through identity's `readOwnAttendanceAccess`, all on the caller's
transaction. The branch proving current authority does not restrict historical
attendance branches. Branch names cross the tenancy boundary through this reader;
the attendance SQL joins only staff-owned tables and the supplied name projection.

Spec 060 57-2a OwnWorkReads consumes provider-owned employee, identity and tenancy
readers on one transaction and sampled clock. Current authority does not narrow
historical business tips. Only tip totals and month-window callbacks are composed.
ADR-0041's 2026-11-07 addendum records the exact four public read dependencies,
their rationale and consequences; the macro import arrows are unchanged.

ADR-0020 attendance QR reads the paired branch name and effective timezone through the existing tenancy
`describeWorkspaces` surface; staff owns the read port. It adds no attendance write or clocking endpoint.

PR 4b personal inbox/bell uses event-supplied user recipients and session/company/recipient authorization
(ADR-0018 §6). In-app storage/results stay inside the notification consumer transaction; no new import,
port or event arrow. The admin composes its notification business area in `app/(dashboard)/_frame`.

The consumer owns the interface. The adapter lives in the consumer's `persistence/` folder and is the **only** file that knows both modules exist. This is what keeps the graph acyclic (`CLAUDE.architecture.md` §6.2).

| Consumer                            | Port it defines                                                                         | Reads from  | What it needs                                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orders` | `CatalogReaderPort` | `catalog` | 35a bounded service list price, names, revision, all four commission rules and threshold flag (ADR-0041); 42-1 the package type for a sale under `FOR SHARE` (type, then component services in ascending id, FR-018b/c; with `selling_stopped_at` since 33b, PP-100.1); later item reads remain as planned in ADR-0010 |
| `orders`                            | `CustomerCreditPort`                                                                    | `customers` | credit limit, current balance, block status                                                                                                                          |
| `payments`                          | `OrderTotalsPort`                                                                       | `orders`    | order total + currency to charge                                                                                                                                     |
| `cash`                              | `ShiftPaymentsPort`                                                                     | `payments`  | tenders belonging to a shift, incl. `PENDING_GATEWAY` ones                                                                                                           |
| `appointments`                      | `ServiceCatalogPort`                                                                    | `catalog`   | service duration, resource type, requires-staff flag                                                                                                                 |
| `appointments`                      | `StaffAvailabilityPort`                                                                 | `staff`     | schedule + leave for a resource                                                                                                                                      |
| `commissions`                       | `EmployeePlanPort` — retired in Phase 1: plan versions live in `commissions` (ADR-0010) | `staff`     | the employee's active commission plan                                                                                                                                |
| `channels`                          | `ChannelFeePort`                                                                        | `expenses`  | how an aggregator commission is booked                                                                                                                               |
| `realtime`                          | `ChannelScopePort`                                                                      | `identity`  | which channels this session may subscribe to                                                                                                                         |
| `staff` | `PersonalMemberships` | `identity` | active membership read and locked recheck; no grants in a personal session (ADR-0027) |
| `staff` | attendance-change authority and `AttendanceChangeReadAccess` | `identity`, `tenancy` | branch request permission, active canonical owners and recipients; company/membership locks after AttendanceState (ADR-0040) |
| `staff` | `EmployeeCreationScope` | `identity` | locked employee-management access and active company membership eligibility for user links (ADR-0021, PR #79) |
| `settings` | `BusinessDiscountAccess`, `DiscountSubjectReader` | `identity` | locked discount-management authority and scoped personal limit/active owner metadata (ADR-0023) |
| `settings` | `BusinessIdentityAccess` | `identity` | locked recheck of `manage:business-identity:business` at the business after the settings row lock (spec 052, 27h-1) |
| `settings` | `ImportedRefundsAccess` | `identity` | locked `manage:imported-refunds:business` on the whole business before the switch write and the same decision rechecked after the settings row lock, so a revocation that commits first wins (spec 058 FR-B03/FR-B06, 46-2a-S) |
| `settings` | `AlertRulesScope.access`, `AlertRulesReadAccess` | `identity` | locked `manage:alert-rules:business` on the whole business, and on the branch for its override, so a branch DENY refuses it (spec 060 D-B13, 62-1), and the same decision, unlocked, for the branch read |
| `settings` | `LogoFileReader` | `files` | `documentFileFacts` after the settings lock: ownership, image type, permission, purge (ADR-0046, 27h-4) |
| worker `files` | `LogoReference` | `@pospay/db` | locks `business_settings` through `lockBusinessLogoReference` and reports whether the file is still the logo; the settings adapter calls the same function, and `files` does not import `settings` (ADR-0046, 27h-3) |
| worker `commissions` | `StatementReminderScope`, `StatementReminderTransactions`, `ReminderRecoveryReaders`, `ReminderRecoveryStore`, `CommissionReminderSchedule` | `settings` (`alertRule` through its own adapter), `identity` and `tenancy` (bound at the worker root) | the reminder job reads the company's businesses and their timezones, the `commissions` feature, the effective alert rules, the explicit `commission_statement_approval` switch and the FR-030 recipients on one transaction per business (FR-053, FR-055, CM-57, CM-58); the schedule recovery reads company ids through the dispatcher's definer and owns the three Redis keys (ADR-0061) |
| worker `staff` | `StatementIdentityReader` | `@pospay/db` | the stored business identity (official names and logo id) read on the statement request's own transaction, so the header and the logo decision come from one source; `staff` does not import `settings` (ADR-0056 §2, spec 061 FR-011) |
| `staff` | `StatementLogoReferenceReader` | `@pospay/db` | the business's bound logo id read through `readBusinessIdentity` on the statement request's own transaction, so the logo decision is fixed on the request row before any attempt; `staff` does not import `settings` (ADR-0056 §1, spec 061 FR-003) |
| `files` | `FileRepository.isBoundBusinessLogo` | `@pospay/db` | the business's bound `logo_file_id` read through `readBusinessIdentity` on the caller's tenant transaction so `POST /v1/files/:id/download` and `POST /v1/files/download` allow a covering member to download only the currently bound settings logo; `files` does not import `settings` (ADR-0046 addendum, spec 079 TQ-1) |
| `identity` | `myWorkspaces` | `@pospay/db` | the company's bound business `logo_file_id` values read in one batch through `readBusinessLogoIds` on the caller's tenant transaction for `GET /v1/me/workspaces`; `identity` does not import `settings` (ADR-0046 addendum, spec 079 TQ-1) |
| `settings` | `DiscountSubjectReader` | `tenancy` | business and branch scope confirmed before identity membership read (ADR-0023) |
| `staff` | `EmployeeDetailAccess` (read-side interface beside the query) | `identity` | effective grants at the persisted business/primary branch and staff feature; never global user existence (ADR-0021, PR #79) |
| `staff` | `ScheduleScope`, `ScheduleReadAccess` | `identity` | schedule permissions and staff feature; writes retain company and ordered membership locks (ADR-0024) |
| `staff` | `ScheduleScope`, `ScheduleReadAccess` | `tenancy` | branch ownership and effective timezone through describeWorkspaces, using PR 19 fallback (ADR-0024) |
| `staff` | `EmployeeAppLinkNames` (read-side interface beside the query) | `tenancy` | the business name and id for the employee-app link screen through describeWorkspaces; access is the route's `manage:employees:business` guard (spec 069, EL-Q3) |
| `orders` | `PackageImportRequestScope.fileFacts` | `files` | READY workbook facts on the request transaction; no bytes/parser in acceptance (ADR-0034, 47-1a) |
| `orders` | `PackageImportTemplateScope.services` | `catalog` | `readPackageImportTemplateServices` returns the open services' names (`closed_at IS NULL`, SI-Q28) on the template transaction, capped at one over the template capacity; names only, no ids or prices (spec 058, 47-2d) |
| `orders` | `PackageImportCommitTransactions.runCommit` | `identity` | `readPackageImportCommitAccess` locks company and caller memberships, checks `import:packages:business` and the orders feature, and returns the one deterministic covering membership frozen as `commit_membership_id` (spec 058, 47-2d) |
| `orders` | `CustomerLookupPort` | `customers` | company-scoped customer existence, name and already-masked phone; reception first finds/creates the customer through customers' own endpoint (ADR-0041) |
| `orders` | `PerformerCheckPort` | `staff` | dated employee/branch eligibility, persisted user link and attendance/approved-leave warnings at occurredAt; staff owns the working-day calculation (ADR-0041) |
| `orders` | `DiscountLimitPort` | `settings` | selected recorder's fresh effective limit, including explicit zero/unlimited/not-configured (ADR-0041); spec 057 reuses it for the selected approver membership's limit, read after the proposal locks (ADR-0051, 057-6) |
| `orders` | `SessionRecordAccessPort` | `identity` | record authority, DENY, orders feature and caller-owned recorder memberships; 35c-2 own context reuses the read (ADR-0041) |
| `orders` | `SessionDayAccess` (read-side callbacks) | `identity`, `tenancy` | fresh independent branch-read permission/orders feature and existing session-place ownership callback (ADR-0041 35b-1) |
| `orders` | `SessionServiceOptionsReads` (read-side callbacks) | `catalog` | recording-form service names, list prices and revisions only; same-transaction public read under record permission (ADR-0041 35c-3) |
| `orders` | `SessionPerformerOptionsReads` (read-side callbacks) | `staff` | dated branch eligibility, names and missing-clock/approved-leave booleans only under record permission; staff owns the working day (ADR-0041 35c-4) |
| `orders` | `SessionPlacePort` | `tenancy` | business timezone and active branch/business relationship (`activeSessionPlace` reads business and branch-effective timezones in one snapshot) (ADR-0041) |
| `orders` | `PackageSaleRequestTransaction.place` | `tenancy` | `packageSalePlace` proves the requested business owns the authorized branch before the pending sale insert (spec 058, 42-3b2) |
| `orders` | `PackageSaleContextReads.access/place/options` | `identity`, `tenancy`, `staff` | sale-only authority and eligible recorders, active place/timezone, and current seller choice facts on one tenant transaction; no session-recording authority (spec 058, 42 picker R1; ADR-0041 addendum 2026-11-18) |
| `catalog` | `SellablePackagePlace` | `tenancy` | public `packageSalePlace` validates the route's company/business/active-branch pair on the picker's transaction before catalog-only SQL (spec 058, 42 picker R1; ADR-0041 addendum 2026-11-18) |
| worker `orders` | `PackageSaleScope.lockType` | worker `catalog` | `readPackageTypeForSale` locks the type `FOR SHARE`, then `lockSessionServicesForSale` locks component services in ascending id and returns their prices/revisions for the frozen sale quote (ADR-0034 addendum 2026-11-11, spec 058 FR-018b/c) |
| worker `orders` | `PackageSaleScope.lockSeller`, `PackageSaleScope.readSeller` | worker `staff` | `lockPackageSeller` takes the employee `FOR SHARE` before `readPackageSeller` returns dated branch eligibility and the persisted user link; no attendance warnings or fresh authorization (ADR-0034 addendum 2026-11-11, spec 058 FR-014) |
| worker `orders` | `PackageSaleScope.customerExists` | worker `customers` | `packageSaleCustomerExists` proves company-scoped customer existence on the sale transaction, with no phone read (ADR-0034 addendum 2026-11-11, spec 058 FR-018) |
| worker `orders` | `PackageSaleScope.readPlace` | worker `tenancy` | `packageSalePlace` returns the active branch's effective timezone on the sale transaction; an inactive accepted branch ends `failed` with the named code `PACKAGE_SALE_BRANCH_INACTIVE`, terminal and not retried (owner decision PP-188, ADR-0034 addendum 2026-11-11, spec 058 FR-018) |
| worker `orders` | `LateNoticeRecipients` | worker `identity`, `tenancy` | branchManagerRecipients and companyOpen on the consumer transaction; active scoped system managers, including recorder/performer (ADR-0041 35b-2) |
| worker `orders` | `LateNoticePlace` | worker `tenancy` | branchPlace names only; the date/timezone remains the saved session snapshot (ADR-0041 35b-2) |
| worker `orders` | `PriceEditNoticeRecipients` | worker `identity`, `tenancy` | branchManagerRecipients and companyOpen on the consumer transaction; active scoped system managers by the effective alert rule (`AlertRulesPort`, spec 060 D-B14, 62-3); the editor is not excluded (ED-Q10) (ADR-0044, 35d-2) |
| `orders` | `EditorNamePort` | `staff` | the editor's active linked employee names (name_ar, name_en) by company, business and user id, read in the edit transaction and stored as a snapshot in the edit-history row; no linked employee ⇒ null names (ADR-0044 §5, 35d-4) |
| `orders` | `SessionEditAccessPort` | `identity` | locked recheck of the editor membership, the edit permission, DENY state and the orders feature inside the edit transaction and before an idempotency replay (ADR-0044 §6, 35d-4) |
| `orders` | `PackageExtensionAccessPort` | `identity` | locked `extend:packages:branch` authority, DENY, orders feature and eligible acting memberships inside the extension transaction (spec 058, 45) |
| `orders` | `PackageRefundAccessPort` | `identity` | locked `refund:packages:branch` authority, DENY, orders feature and eligible acting memberships inside the refund transaction, rechecked before an idempotent replay (spec 058, 46-2, ADR-0010 addendum 2026-11-13); the same authority is read unlocked for the `can_refund` hint on the package detail (46-3) |
| worker `orders` | `PackageRefundNoticeRecipients` | worker `identity`, `tenancy` | branchManagerRecipients for the four scoped manager roles and companyOpen on the consumer transaction (reuses `line-cancel-recipients.adapter.ts`); the refunder is not excluded (spec 058 FR-056, 46-3) |
| worker `orders` | `PackageRefundNoticePlace` | worker `tenancy` | branchPlace names only (reuses `line-cancel-place.adapter.ts`); the date and the timezone come from the refund row and the branch (spec 058 FR-056, 46-3) |
| `orders` | `ImportedRefundsPort` | `settings` | the business's `imported_refunds_enabled` switch, read on the refund's own transaction and only for an imported entitlement; a missing row or a null value means off (spec 058 FR-053, 46-2, ADR-0010 addendum 2026-11-13) |
| worker `orders` | `PriceEditNoticePlace` | worker `tenancy` | branchPlace names only; the date comes from the event and the timezone from the saved session snapshot read by the orders repository (ADR-0044, 35d-2) |
| worker `orders` | `PerformersChangeNoticeRecipients` | worker `identity`, `tenancy` | branchManagerRecipients and companyOpen on the consumer transaction; active scoped system managers by the effective alert rule (`AlertRulesPort`, spec 060 D-B14, 62-3); the changer is not excluded (ADR-0044 addendum, spec 055, 37b-3) |
| worker `orders` | `PerformersChangeNoticePlace` | worker `tenancy` | branchPlace names only; the date comes from the event and the timezone from the saved session snapshot read by the orders repository (ADR-0044 addendum, spec 055, 37b-3) |
| `orders` | `DiscountApprovalAccessPort` | `identity` | `lock()` then `read(at)`: `approve:discounts:branch` at the proposal's branch, DENY, the orders feature and the caller's eligible approver memberships (remote: the user's; PIN: the holder's filtered to the device's branch) inside the decision transaction (ADR-0051, spec 057, 057-6) |
| `orders` | `DiscountPinApproverPort` | `identity` | verifies phone + PIN through identity's existing staff PIN facility (reservation, D-08 lockout, placeholder hash) outside the transaction and returns the holder's user id, the PIN revision and a `confirmBinding` recheck, or `refused` / `locked` / `busy`; no session (ADR-0051, spec 057, 057-7) |
| `orders` | `DiscountPinFencePort` | `identity` | locks the active device row and the approver's PIN-revision row under `FOR SHARE`, then runs the verified outcome's `confirmBinding` recheck of the global phone binding, all inside the decision transaction (ADR-0051, spec 057, 057-7) |
| `orders` | `DiscountDeviceScopePort` | `identity` | the business of an active paired device in the device's branch, or null for an inactive device or one from another branch (ADR-0051, spec 057, 057-7) |
| worker `orders` | `DiscountApprovalNoticeRecipients` | worker `identity`, `tenancy` | `discountApproverRecipients(branch)` and companyOpen on the consumer transaction: active users whose membership covering the branch effectively grants `approve:discounts:branch` (role defaults and ALLOW, minus any covering DENY), not the ADR-0037 manager rule; the requester is dropped (PP-15.2, ADR-0051, 057-3) |
| worker `orders` | `DiscountApprovalNoticePlace` | worker `tenancy` | branchPlace names only; service names come from the event (ADR-0051, 057-3) |
| worker `orders` | `DiscountSelfApprovalNoticeRecipients` | worker `identity`, `tenancy` | the scoped-role reader with the roles of the kind's effective alert rule (by default `owner`, DA-Q11): every active membership in those roles covering the branch, the approver not excluded (spec 057 D-19, ADR-0051, 057-3b) |
| worker `orders` | `DiscountSelfApprovalNoticePlace` | worker `tenancy` | branchPlace names only; service names come from the event (ADR-0051) |
| `commissions`                       | `EmployeeDirectoryPort`                                                                 | `staff`     | employee names — statements, live estimate (ADR-0010)                                                                                                                |
| `commissions` | `BusinessCalendarPort` | `tenancy` | the business timezone for "today" and the months a plan version or service override locks, and its creation month, the earliest month a `whole_period` version may name; bound at the composition root, no import arrow (spec 059 D-16, ADR-0054 §4, 49-1) |
| worker `commissions` | `CommissionLineProjectionScope.businessTimeZone` | worker `tenancy` | the business timezone for the projection's current period, read on the consumer transaction and bound at the worker composition root; no import arrow (spec 059 D-16, ADR-0054 §4, 50-1) |
| worker `commissions` | `CommissionSalaryProjectionScope.employeeBusiness` | worker `staff` | the immutable business of a legacy `SalaryChanged` without `business_id`, read by `readEmployeeBusiness` on the consumer transaction (soft-deleted employees included) and bound at the worker composition root; no import arrow (spec 059 FR-018b, CM-25, 50-2b card 2) |
| worker `commissions` | `CommissionSalaryProjectionScope.businessCalendar` | worker `tenancy` | the business time zone and creation date that give a salary entry's current and start months, read by `businessCalendar` on the consumer transaction and bound at the worker composition root; no import arrow (spec 059 FR-042, manager decision D2 2026-11-11, 50-2b card 2) |
| worker `commissions` | `ServiceLineCoverageReader` | worker `orders` | every retained service line of the company (ACTIVE and CANCELLED) with its latest revision, paged by line id, read by `readServiceLineCoveragePage` on the report's tenant transaction and bound at the worker composition root `apps/worker/src/report-commission-coverage.ts`; used only to prove coverage, never to build a projection; no import arrow (spec 059 CS-Q41, ADR-0054 §4 addendum 2026-11-12, 50-3c) |
| worker `commissions` | `PackageSaleCoverageReader` | worker `orders` | every sold package entitlement of the company (`SOLD` only, imports excluded) with its latest revision, paged by entitlement id, read by `listCurrentPackageSales` on the report's tenant transaction and bound at the same composition root; used only to prove coverage, never to build a projection, and it returns no event ids (owner answer CS-Q51, 2026-11-21: the retained-event replay projects and discharges, the reader verifies fail-closed; ADR-0054 §4 addendum, 50-4); no import arrow |
| worker `commissions` | `SalaryCoverageReader` | worker `staff` | the salary history as (employee, effective date, revision), soft-deleted employees included, paged by employee and date, read by `readSalaryCoveragePage` on the report's tenant transaction and bound at the same composition root; coverage proof only; no import arrow (spec 059 CS-Q42, ADR-0054 §4 addendum 2026-11-12, 50-3c) |
| worker `commissions` | `CoverageCompanyReader` | worker `tenancy` | the company exists and is not deleted, read by `companyOpen` on the report's tenant transaction and bound at the worker composition root apps/worker/src/report-commission-coverage.ts; scope check only; no import arrow (spec 059, 50-3c review round 3) |
| worker `commissions` | `CoverageTipExistenceReader` | worker `orders` | an original tip revision exists after the PostgreSQL bound, with no upper date cap; `createSessionTipsAfterBoundReader` checks the business and tenant under `withTenant`, bound only at `apps/worker/src/issue-commission-coverage.ts`; no import arrow or new grant (ADR-0054 §6, #1223 item 13, 53-2 B1) |
| worker `orders` | `SessionTipBusinessReader` | worker `tenancy` | business existence from `businessTimeZone` on the same tenant transaction; bound at the issuance CLI root so Orders queries read no tenancy table directly; no import arrow (53-2 B1) |
| worker `commissions` | `CoverageIssuanceDependencies.businessIds` | worker `tenancy` | all company business ids from `coverageBusinessIds` under `withTenant`; bound at the issuance CLI root to reject partial dry-run scopes as well as partial issuance; no import arrow (53-2 B1) |
| worker `commissions` | `CoverageBusinessReader` | worker `tenancy` | a business named in the coverage report's tip scope belongs to the company, answered by `businessTimeZone` (null for another company's or an unknown business) on the report's tenant transaction under `withTenant` as `pospay_app` and bound at the worker composition root apps/worker/src/report-commission-coverage.ts; scope check only, so a foreign business is refused with `COMMISSION_COVERAGE_SCOPE_INVALID` instead of reading nothing and printing `COVERED`; no import arrow, no new role, no new grant (issue #1032, spec 059 delivery R9) |
| worker `commissions` | `ParkedAlertOwnersReader` | worker `identity` | the company's canonical owner memberships active at the alert instant, read by `companyOwners` on the alert's tenant transaction under `withTenant` as `pospay_app` and bound at the worker composition root; the recipients of the parked-event bell, not a permission rule (ADR-0012 §3, A4); no import arrow |
| `commissions` | `CommissionPlanAccessPort` | `identity` | the locked recheck of `manage:commission-plans:business` and the `commissions` feature inside plan-version and service-override transactions, including before idempotent replay (FR-010); bound at the composition root, no import arrow (ADR-0054 §4, 49-1) |
| `commissions` | `CommissionStatementPayAccessPort` | `identity` | the locked recheck of `pay:commissions:business` (CS-Q4), business-wide read (54-1-PAY-1) and the `commissions` feature inside the mark-statement-paid transaction, including before idempotent replay (CM-42); bound at the composition root, no import arrow (54-1) |
| `commissions` | `EmployeeRowLockPort` | `staff` | the `FOR NO KEY UPDATE` lock on the employee row before version allocation or service-override writes (FR-008, FR-012); bound at the composition root, no import arrow (ADR-0054 §4, 49-1) |
| `commissions` | `CommissionServiceReaderPort` | `catalog` | service existence in the target business on the writer's transaction through root-bound readSessionServices; the live catalog rule never replaces a historical line snapshot (FR-011, ADR-0054 §4, 49-1; no import arrow) |
| `commissions` | `CommissionServiceOverrideListReads` (read-side interface beside the query) | `identity`, `staff`, `tenancy`, `catalog` | unlocked permission/feature recheck through readCommissionPlanListAccess, active employee existence through employeeExistsInBusiness, the business timezone through businessTimeZone, and since 49-2a the override screen's service page through readCommissionOverrideServices (CS-Q49 name, catalog rule and price; CS-Q50 closed included) on the same read transaction; callback adapter bound at app.ts, without a write port, cross-context join or import arrow (FR-013, FR-013a, ADR-0054 §4, 49-1 and 49-2a) |
| `commissions` | `CommissionPlanEmployeeListReads` (read-side interface beside the query) | `identity`, `staff`, `tenancy` | unlocked permission/feature recheck through readCommissionPlanListAccess, the business timezone through businessTimeZone and the plan screens' employee names and numbers through readCommissionPlanEmployeeNames on the same read transaction; runner bound in commissions.module.ts, providers at app.ts, without a write port, cross-context join or import arrow (FR-010a, ADR-0054 §4 addendum 2026-11-02, 48-2b) |
| `commissions` | `CommissionEstimateProviders` (read-side interface beside the estimate use case) | `identity`, `staff` | the reader's effective branch set and the commissions feature through `readCommissionScope` and `readCommissionFeatureEnabled`, plus the employee's display name and her dated branch attachments through `readCommissionEstimateEmployees` and `readCommissionBranchAttachments`, all on the estimate's own read-only transaction; providers bound at app.ts, without a write port, cross-context join or import arrow (FR-021, FR-023, CS-Q20 = PP-20.1, spec 059 D-16 and D-25, 50-5) |
| `commissions` | `StatementExportReaders` (apps/api/src/modules/commissions/persistence/statement-export-transactions.ts) | `identity` | the requester's effective branch set and the commissions feature on the request and collect transactions (`readCommissionScope`, `readCommissionFeatureEnabled`), and the membership the export request row records (`readCommissionRequesterMembership`); bound at the composition root, no import arrow (spec 059 FR-050, 56-1c) |
| `commissions` | `StatementExportBindings.documents` (apps/api/src/modules/commissions/commission-statement-export.providers.ts) | `staff` | the ADR-0049 document transport, bytes store and status reader (`createDocumentRenderTransport`, `createRedisDocumentBytesStore`, `createDocumentStatusReader`), the same adapters the attendance statement uses; bound at the composition root, no import arrow (56-1c) |
| `commissions` | `OwnCommissionEstimateBindings` (apps/api/src/modules/commissions/commission-own-estimate.providers.ts) | `identity`, `staff`, `tenancy`, `catalog` | the own-commission-estimate context (the employee from the session via `readOwnEmployee`, the live `read:commissions:own` check through `readOwnCommissionsAccess`, the tree and time zone from `describeWorkspaces`/`activeBusinessTimeZone`) and the service names (`readCommissionServiceNames`); bound at the composition root in `apps/api/src/commission-own-estimate-bindings.ts`, no import arrow (spec 060 57-3) |
| `commissions` | branch-names reader `CommissionStatementProviders.branchNames` (ports/commission-statement-providers.port.ts), bound at the app root to tenancy's `readCommissionBranchNames`; 53-2 reuses it | `tenancy` | the names of the branches where the work was done, read live by the open month's view and review (they enter the statement fingerprint), read again in the approval transaction and frozen in the statement lines; the export reads the frozen names (spec 059 D-20, CS-Q35, 56-1b-fz; no import arrow) |
| `commissions` | statement providers `CommissionStatementProviders` (ports/commission-statement-providers.port.ts; read-side interface beside the statement use cases) | `identity`, `staff`, `tenancy`, `customers`, `catalog` | the reader's effective branch set and feature through `readCommissionScope`, the employees (with whether their employment overlaps the month, FR-033) and dated branch attachments through `readCommissionStatementEmployees` and `readCommissionBranchAttachments`, branch, service and customer names, all on the statement's own transaction (read-only for GET, the writer's for generate); the generate guard re-check is identity's `readCommissionReviewAccess` bound at app.ts; no write port, cross-context join or import arrow (spec 059 FR-025…FR-028, D-16, D-25, 51-1 PR 2) |
| `commissions` | statement writers' readers `CommissionStatementReviewReaders` (ports/commission-statement-review.port.ts), bound at the app root to identity's `readCommissionReturnAccess`, `readCommissionActorMembership` and `readCommissionApprovers` | `identity` | the returner's permission (review **or** approve) with the business-wide read of commissions, the membership recorded with the review or the return, and the approvers who receive the `StatementAwaitingApproval` notice; the notice's recipients are the holders of `approve:commissions:business` who are business-wide readers, by the same predicate as the guard (spec 059 FR-029, FR-030, FR-031, CS-Q52 = PP-227; bound at the app root, without a write port, cross-context join or import arrow) |
| `commissions` | service-names reader `readCommissionServiceNames` (apps/api/src/modules/catalog/persistence/commission-service-names.reader.ts), bound at the app root to the estimate's `CommissionEstimateProviders` | `catalog` | service names for the statement detail, the export and the live estimate, read live while the month is open and frozen at approval (spec 059 D-16, D-20, FR-023; no import arrow) |
| `commissions` | notification-recipients reader `CommissionPermissionHoldersReader` (ports/commission-block-notice.port.ts), bound at the worker composition roots to identity's `businessPermissionHolders` | `identity` | owners and managers who receive the reminders and bells, filtered by the endpoint's own permission predicate (spec 059 D-16, FR-030; root-bound, no import arrow, D-16) |
| `commissions` | employee-business-and-branch-attachments reader (port named by the sub-PR that adds it) | `staff` | the employee's business and her dated branch attachments, read once in the approval transaction for the frozen attachment snapshot (spec 059 D-16, FR-018b, FR-033; no import arrow) |
| `commissions` | customer-names reader `CommissionStatementProviders.customerNames` (ports/commission-statement-providers.port.ts), bound at the app root to customers' `readCommissionCustomerNames` | `customers` | the customer's full name for the statement detail and the export, never a phone (spec 059 D-16, D-20; no import arrow) |
| `commissions` | approval access reader `CommissionStatementApproveReaders.approveAccess` and explicit-switch reader `CommissionStatementApproveReaders.explicitFeature` (persistence/commission-statement-approve-scope.ts), bound at the app root to identity's `readCommissionApproveAccess` and `readExplicitCompanyFeature` | `identity` | the approver's `approve:commissions:business` decision with the same locks and business-wide-read rule as the review check, and the approval switch read from a company feature override with no plan fallback, after the coverage state-row lock (ADR-0054 §7 step 5, §9; no import arrow) |
| `commissions` | employment-dates reader `EmployeeEmploymentPort` (ports/employee-employment.port.ts), bound at the app root to staff's `readEmployeeEmploymentDates` | `staff` | the hire date, contract end and local deletion day of the employees of the approved month, deleted ones included, so a departed employee's negative balance is not carried again (spec 059 D-22; no import arrow) |
| `commissions` | pending-events counter `PendingCommissionEventsPort` (ports/pending-commission-events.port.ts), implemented by commissions' own `pendingCommissionEvents` over the ADR-0012 definer function | — | the number of counted commission events still without a consumption mark, read through `public.statement_pending_commission_events` only; `pospay_app` never reads the outbox (ADR-0012 §2; no cross-module arrow) |
| `commissions` | tips bootstrap reader `CurrentTipSessionsReader` (named by 50-3) and package-sale coverage reader `PackageSaleCoverageReader` (named by 50-4; lines and salaries are replayed from the outbox through a `packages/db` facade, not a port, spec 059 D-15) | `orders` | the latest revision of each input, in paged form: tips carry their event ids for the bootstrap before approval opens, and package sales return identity and revision only, no event ids (owner answer CS-Q51, 2026-11-21); bound at the composition root, never read from commissions code (spec 059 D-15, ADR-0041 §6; no import arrow) |
| `customers`                         | `PerformerNamePort`                                                                     | `staff`     | performer's first name, in the rating message (ADR-0010)                                                                                                             |
| worker `customers` | `AlertRulePort` | worker `settings` | the effective `LOW_RATING` rule (branch override, otherwise the business rule, master switch applied), read at the worker's decision instant (ADR-0010 addendum A-2, spec 060 D-B9, 61-1h) |
| worker `customers` | `LowRatingRecipientsPort` | worker `identity` | `branchManagerRecipients` for the rule's roles and the new `ratingCommentReaders` for the comment partition, deduplicated and sorted at the decision instant (ADR-0010 addendum A-2, BR-B4, reader 61-1g, adapter 61-1h) |
| worker `customers` | `LowRatingPlacePort` | worker `tenancy` | `branchPlace` names and `companyOpen` eligibility on the consumer transaction (ADR-0010 addendum A-2, 61-1h) |
| API `customers` | own rating-summary authority (`OwnRatingReads.context`) | API `staff`, API `identity`, API `tenancy` | the business and its active branches (`describeWorkspaces`), the caller's own eligible employee (`readOwnEmployee`), membership + feature `customers` + `read:ratings:own` (`readOwnRatingsAccess`), and the business timezone (`activeBusinessTimeZone`), all on the read transaction (ADR-0010 addendum 2026-11-21, spec 060 FR-A05/FR-B14, 61-2a) |
| API `customers` | `StaffColumnsPort.allowed` (first use by a route) | API `settings` | the `rating_average` gate of the rating summary; the `reads` line already exists (ADR-0010 addendum 2026-10-21) |
| API `customers` | admin ratings reads (`RatingsListReads.access`, `.branchNames`, `.timeZone`, `.employeeNames`) | API `identity`, API `tenancy`, API `staff` | the branches the caller reads now (`readRatingsReadAccess`: a current manager membership among the four roles that covers the branch and itself carries the `read:ratings:branch` ALLOW, any covering DENY from an active membership removing it, the canonical owner ignoring DENY, customers feature; the same rule as the worker's `ratingCommentReaders`, owner decision 2026-11-22), the business's branch names (`describeWorkspaces`), the business time zone for the default month (`businessTimeZone`) and the names of the employees shown (`readEmployeeDisplayNames`), all on the one read-only snapshot of `GET /v1/businesses/:businessId/ratings` and `/ratings/averages` (ADR-0010 addendum A-2, spec 060 FR-B15, 61-2b, 61-2c) |
| `customers`                         | `DaySessionsPort`                                                                       | `orders`    | the customer's active lines and performers for a business day — read at claim time, the authoritative boundary for rating attribution (ADR-0010)                     |
| `customers`                         | `BusinessNamesPort`                                                                     | `tenancy`   | the business's Arabic and English name, shown on the public rating page (spec 060 D-B9, 60-1)                                                                    |
| API `customers` | `CustomerImportFileFactsPort`, `CustomerImportObjectBytes` | API `files` | the verified upload's facts and its bounded bytes, bound at `app.ts` from the files module's own readers, so `customers` never imports `files` (073 D-2) |
| API `customers` | `CustomerImportScopeReads` | API `tenancy` | `describeWorkspaces` for the target scope's business and `businessCountry` for the country that fixes the default calling code (CI-Q7, OQ-1) |
| `staff` | `EmployeeDocumentScope.file` | `files` | a READY file uploaded by the recorder for this employee and business, read in the same tenant transaction; staff keeps the verified key only (ADR-0031) |
| `staff` | `EmployeeDocumentReadAccess`, document-type authority | `identity`, `tenancy` | locked read/manage files and manage:document-types:company; business timezone for the expiry badge (ADR-0031) |
| worker `staff` | `DocumentExpiryTransactions.timeZone` | worker `tenancy` | business timezone for the expiry window, reusing ADR-0031's staff-to-tenancy read; discovery stays on outbox delivery (ADR-0032) |
| worker `staff` | `BranchManagerRecipients.forBranch` | worker `identity` | active system-role managers whose scope covers the shift branch, at the injected instant; caller checks company eligibility through tenancy (ADR-0037); PR 62 does not remove this read |
| worker `staff` | `BranchManagerRecipients.companyOpen` | worker `tenancy` | company eligibility before candidate paging and again under the employee lock, on the caller's tenant transaction (ADR-0037) |
| worker `staff` | `BranchPlaceReader` | worker `tenancy` | both branch names, the business display names and the effective timezone (branch, otherwise business) on the caller's tenant transaction; adapter bound at the staff composition root (ADR-0037; the attendance statement reuses it for its names, ADR-0056 addendum 2026-10-25); PR 62 does not remove this read |
| worker `staff` | `FileReaderRecipients.holders` | worker `identity` | users of active memberships who effectively hold `read:files:business` at the employee's business (role grants, personal ALLOW/DENY overrides, the canonical owner ignores DENY), read on the document-expiry job's locked transaction; the `DOCUMENT_EXPIRING` recipients are these holders, narrowed to the rule's role candidates when the rule names roles (ADR-0037 addendum 2026-10-23, spec 060 AL-Q7, issue #489, 62-2d) |
| worker `staff` | `LockedShiftEnding.userHasAccess`, `LockedNotClockedIn.userHasAccess` | worker `identity` | `activeMembership`: whether the employee's linked user holds a membership active at the decision instant that covers the company, her business or one of her branches (any role; the branch ids come from staff), read on the shift-ending detector's locked employee transaction; without one the reminder carries no push recipient (ADR-0052 §5, ADR-0053 decision 13, 064-3); the not-clocked-in detector reads it the same way on its own locked employee transaction, and without a current personal access the employee's own push is not sent (ADR-0052 §5, 28b-5) |
| worker `staff` | `StaffAccessNoticePorts.companyOpen`, `StaffAccessNoticePorts.owners` | worker `tenancy`, worker `identity` | company eligibility before the recipients snapshot, and the company's active canonical owners at the decision instant, read on the staff-access-notice consumer's transaction (spec 076 FR-F2-3, ADR-0063) |
| worker `staff` | `StaffAccessNoticePorts.readActorRecord`, `StaffAccessNoticePorts.readActorProfile` | worker `identity` | the temporary PIN's setter and instant (`set_by`, `set_at` only — never `pin_hash`) and the actor's active role snapshot, read on the same consumer transaction; without them the bell names the actor by role or falls back to a generic user (spec 076 FR-F2-3, ADR-0063) |
| `staff`, `customers`, `commissions` | `AlertRulesPort`, `StaffColumnsPort`                                                    | `settings`  | alert rules (recipients, channels) and staff-app columns — reads (ADR-0010)                                                                                          |
| `staff` | `AlertRulesPort.roleHolders` | `identity` | active system-role holders whose company, business or branch membership covers the event branch at the event time, with the canonical company-owner flag; read on the attendance-change writer's transaction (ADR-0040 addendum 2026-10-21, spec 060 D-B13, 62-2b) |
| `orders` | `StaffColumnsPort` | `settings` | the business's allowed staff-app columns and `staff_months_back`, read in the «شغلي» transaction so a hidden column never leaves the server (ADR-0010 addendum 2026-10-21, spec 060 D-A3, 57c-1) |
| worker `orders` | `AlertRulesPort` | worker `settings` | the effective alert rule (branch override, otherwise the business rule, master switch applied) for the late, edit, cancel and performers bells; its roles feed `branchManagerRecipients` (ADR-0010 addendum 2026-10-21, spec 060 D-B14, 62-3) |
| worker `staff` | `AlertRulesPort` | worker `settings` | the effective alert rule for the not-clocked-in, break-not-returned and break-returned-at-another-branch alerts, read on the detector's locked employee transaction; its delay, roles and on/off drive the decision and the `suppressed_at` ledger row, and the kind's fixed employee push recipient is sent as its own PUSH request event when the linked user's personal access is current (28b-5) (ADR-0010 addendum 2026-10-21, spec 060 D-B14/D-B15, 62-2); also the `SHIFT_ENDS_SOON` rule for the shift-ending reminder, whose lead (not a delay), on/off and fixed employee push recipient drive that detector's decision and ledger row (ADR-0053 decisions 2 and 8, 064-3); also the `ATTENDANCE_EXCEPTION` and `DOCUMENT_EXPIRING` rules for the missed-out and document-expiry jobs (62-2d) |
| worker `orders` | `TeamAlertContactsPort` | worker `identity` | the e-mail and phone of the alert's resolved recipients for the `EMAIL` and `WHATSAPP` channels, read only when a rule enables an external channel, by `teamAlertRecipientContacts` (the bounded `team_alert_recipient_contacts` definer, ADR-0003 §6a, spec 060 AL-Q6, 62b-1) on the consumer transaction under `withTenant` as `pospay_app`; the late, edit, cancel, performers and discount-self-approval notices share one adapter |
| worker `customers` | `TeamAlertContactsPort` | worker `identity` | the same bounded contact read for the low-rating alert's external channels; those recipients always use the parameterless `low_rating` template and never carry the comment (RT-Q9, 62b-1) |
| worker `staff` | `LockedNotClockedIn.contacts`, `LockedBreakNotReturned.contacts` and the attendance-exception and document-expiry recipient readers | worker `identity` | the same bounded contact read on the detector's locked transaction (`readTeamContacts`), used only when the effective rule enables `EMAIL` or `WHATSAPP`; `shift_ends_soon` stays push-only (62b-1) |
| API `staff` | `AlertRulesPort.contacts` | API `identity` | the same bounded contact read for the attendance-change request and decision alerts, on the writer's own transaction (62b-1) |
| worker `commissions` and API `commissions` | `StatementReminderReaders.contacts`, `CommissionStatementReviewReaders.contacts` | `identity` | bound at the worker and API composition roots to `teamAlertRecipientContacts`; no import arrow; the statement review and approval alerts read contacts only when the rule enables an external channel (62b-1) |
| worker `customers` | `BranchScheduleHoursPort` | worker `tenancy` | the branch's opening hours and effective timezone through `branchScheduleHours` on the caller's transaction, for the rating request day and closing time; adapter bound at the customers composition root, not an injected callback (ADR-0010 addendum 2026-10-21, spec 060 D-B3, 59-1) |
| worker `customers` | `DaySessionsPort` | worker `orders` | bound by an injected callback (`daySessionsReader`) at the worker composition roots; customers does not import orders — `readRequestDayState`, `readRecordedAt`, and `activeLines`/`sessionsSince`/`countSince`/`watermark` are read-only, while `assignRequestDay` performs the bounded set-once write of `service_sessions.rating_request_day` and `service_sessions.rating_recorded_cutoff` recorded below (ADR-0041 & 2026-11-28 addendum, spec 060 D-B2, FR-B06, PP-286 T-3 / #452, 59-1) |
| `catalog` | `ImportFileFactsPort`, `ObjectBytesReader` | `files` | verified import-file facts on the caller's tenant transaction and bounded object bytes through the files runtime; catalog-owned ports bound at `apps/api/src/app.ts`, no catalog-to-files import arrow (ADR-0034 services-import addendum, spec 072 D-4, SI-T1) |

### 3.1 The one synchronous cross-module write (ADR-0003 §5.3)

| Consumer   | Port it defines   | Writes to                                                       | Why not an event                                                                                                                             |
| ---------- | ----------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `identity` | `CompanyRegistry` | `tenancy` (`registerCompany`, exported from `tenancy/index.ts`) | `onboard-company` creates the company and its first owner membership in one transaction; a company without an owner must never be observable |

**The spec 076 bounded exception (ADR-0063, provisional number).** The staff use case `grant-employee-access`
opens the tenant transaction and identity functions write inside it and on the auth side: a membership and a
temporary PIN inside the caller's `tx` (`grantStaffMembership`, `saveTemporaryStaffPin`), and the staff user in
its own auth transaction (`provisionStaffUser`, `cancelStaffUser`). Only `identity` imports `packages/auth`, so
`staff` reaches all of them through identity's `index.ts` with the caller's transaction, the existing pattern of
`employeeUserLinkAvailable` and `lockEmployeeManagementAccess`. An event cannot serve: the grant must refuse on
the employee lock and end in one observable final state per operation id (FR-F1-6). Each arrow below is checked
by `pnpm module-map:check` against the real files, and the alternative — identity writing `employees` — would put
an HR table in identity.

**The PP-286 T-3 bounded set-once write (ADR-0041 addendum 2026-11-28, #452 item 1).** Worker `customers` invokes
the root-injected `DaySessionsPort.assignRequestDay` callback (`orders/persistence/session-request-day.writer.ts`
`assignSessionRequestDay`, exposed on `orders/index.ts` `daySessionsReader`) inside the caller's locked
`withTenant` transaction so `service_sessions.rating_request_day` and its branch cutoff are stamped once in one
statement, guarded by the DB set-once trigger, before scheduling or claiming acts on that day's sessions;
`customers` never imports `orders`, and `assignSessionRequestDay` fails on missing session or tenant mismatch
without touching any other column. The write also refuses a pre-cutover visit: it conditions on
`rating_pre_cutover = false` and returns `null` for a visit that has no stored day, and the scheduler and the claim
then drop that visit from the day's session set instead of computing a day for it from the present hours
(ADR-0041 addendum 2026-11-29, owner answer 2026-11-29 «ما نبعتش للزيارة دي»).

No other port may write. A second synchronous write needs its own ADR and a row here.

> `payments → orders` and `orders → catalog` exist as ports in **both directions of the list** without creating a cycle, because neither module imports the other — the adapters do. If a new port would create a cycle **between adapters**, use an event instead.

---

PR 20 (ADR-0013 §9, ADR-0027) injects the auth-owned restricted passkey facade at
`apps/api/src/app.ts` into staff's registration/attendance verification port. It changes only
identity challenge/credential counters; staff owns the binding, audit and outbox. Staff never
imports auth. Personal-session eligibility comes from staff's exported reader, using the identity
membership read port, and runs again on every request. No business permission is attached.
The main root also injects staff's active-binding reader into auth for registration exclusions.
Identity lists the verified user's membership company ids with `withUser`; staff reads bindings
inside each `withTenant` and supplies only opaque passkey ids. Auth reads no tenant table and
retains inert orphan credentials without excluding them or implicitly activating them.

PR 23 card clocking reads the operator's `clock:attendance:branch` grant through identity's
existing access reader, and card issue/revoke reuse identity's employee-management read/lock
helpers. Staff owns the card domain, persistence, endpoints and audit; no new import arrow and
no event consumer is added.

PR 33 package types remain catalog-owned master data. Creation and full replacement publish no event;
orders will read their components through the existing CatalogReaderPort at sale (ADR-0010).
Catalog and orders own separate definition validators (spec 037 TD-1, ADR-0035 precedent), checked
against the data-only cases in `apps/api/test/package-definition-cases.ts`; no new import arrow.

## 4. Event arrows (the default for state changes)

The producer appends to the outbox inside its own transaction and knows **none** of its consumers. Adding a consumer changes zero lines in the producer.

| Event                                                                       | Produced by     | Consumed by                                                                                       |
| --------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| `OrderCreated`                                                              | `orders`        | `kitchen`, `realtime`, `channels`                                                                 |
| `OrderCompleted`                                                            | `orders`        | `inventory` (deduct), `commissions` (entries), `loyalty` (points), `realtime`                     |
| `OrderCancelled`                                                            | `orders`        | `inventory`, `commissions` (reverse), `kitchen`, `realtime`                                       |
| `ServiceCompleted` — replaced in Phase 1 by `ServiceLineChanged` (ADR-0010) | `orders`        | `commissions`, `appointments`                                                                     |
| `ReturnPosted`                                                              | `orders`        | `inventory`, `commissions` (negative entries), `loyalty`                                          |
| `PaymentCaptured`                                                           | `payments`      | `orders` (status), `cash` (tender), `loyalty`, `realtime`                                         |
| `PaymentRefunded`                                                           | `payments`      | `orders`, `cash`, `commissions`                                                                   |
| `PaymentFailed`                                                             | `payments`      | `orders`, `realtime`, `notifications`                                                             |
| `CashShiftClosed`                                                           | `cash`          | `reporting`, `notifications` (manager summary)                                                    |
| `AttendanceClockedIn` / `AttendanceClockedOut` / `AttendanceMissedOut` (ADR-0028) | `staff` (API scan; worker missed-out job also emits `AttendanceMissedOut`, ADR-0032) | No business consumer; attendance never changes commission. Worker `staff` upserts the company's missed-out and not-clocked-in schedules on `AttendanceClockedIn` delivery (ADR-0032/0037) |
| `AppointmentBooked`                                                         | `appointments`  | `notifications` (reminder schedule), `realtime`                                                   |
| `AppointmentCompleted`                                                      | `appointments`  | `orders`, `commissions`                                                                           |
| `StockPosted`                                                               | `inventory`     | `reporting`, `notifications` (low-stock alert), `realtime`                                        |
| `DeviceRegistered` / `DeviceRevoked`                                        | `identity`      | `realtime`, `notifications`                                                                       |
| `MemberInvited` | `identity` | None in Phase 1; known to the dispatcher. Ids and the invited role/scope only — no email, no link, no token (spec 076 G1) |
| `GatewayAccountConnected`                                                   | `payments`      | `notifications`, `platform`                                                                       |
| `NotificationDelivered` / `NotificationFailed`                              | `notifications` | `reporting`; `NotificationDelivered` also worker `customers` (`customers.rating-sent-v1`: `rating_request` over WhatsApp with status `SENT` moves the request `SENDING → SENT`, spec 060 D-B8, 59b-3; every other template, channel and status is ignored) |
| `NotificationSendAuthorized` (internal, ADR-0018)                           | `notifications` | worker transport publisher → `notifications-send` BullMQ queue, outside database-effect consumers |
| `PushSendAuthorized` (internal, ADR-0052)                                   | `notifications` | worker transport publisher → `push-send` BullMQ queue (id-only job), outside database-effect consumers; routed only when the worker's push readiness is on (ADR-0052) |
| `DocumentReady`                                                             | `reporting`     | `notifications`, `realtime`                                                                       |
| `SalaryChanged` | `staff` | worker `commissions` consumer `commissions.project-inputs` (50-2b card 2); the backfill of previously published rows is 50-3's replay (ADR-0012 amendment, Waleed 2026-10-08); publication alone never satisfies commission approval |
| `LeaveRequested` / `LeaveCancelled` / `LeaveApproved` / `LeaveRejected` / `LeaveRevoked` | `staff` | No consumer yet; known to the dispatcher. Phase 1 leave screens poll; PR 26 does not read leave (CA-Q13); staff in-app delivery remains deferred by DL-Q3 in spec 025 |
| `EmployeePasskeyBound` | `staff` | None in Phase 1; known to the dispatcher, binding history is read directly under the polling exception (ADR-0029) |
| `EmployeePasskeyUnbound`                                                    | `staff`         | None in Phase 1; known to the dispatcher, admin polls binding history (ADR-0029)                     |
| `EmployeeDocumentRecorded` | `staff` | No business consumer. Worker `staff` registers the company's document-expiry schedule on delivery (PR 15, ADR-0032 pattern); the job reads `expires_on` and `alert_days` from the tables (ADR-0031) |
| `EmployeeImported` | `staff` | None in Phase 1; known to the dispatcher (ADR-0034) |
| `EmployeeImportCommitRequested` | `staff` | `staff` worker registers per-company employee-import-recovery sweep (PR 24 / ADR-0022 discovery), then transports employee-import-commit after outbox claim commits (ADR-0034, ADR-0018) |
| `ServiceImportCommitRequested` | `catalog` | `catalog` worker registers the per-company service-import-recovery sweep (PR 24 / ADR-0022 discovery), then transports service-import-commit after the outbox claim commits; id-only `{ preview_id }`, company in the envelope (ADR-0034 services-import addendum, ADR-0018) |
| `ServiceCategoryClosingRequested` | `catalog` (emitted from 32b-cat-2-worker sub-PR 3, in the accept transaction of a close or reopen above 300 services) | worker `catalog` `service-category-closing` processor (sub-PR 2); id-only `{ closing_id }`, company in the envelope, transported after the outbox claim commits (ADR-0018); no business consumer |
| `ImportCommitted` | `staff`, `orders` (package commit summary; transport activation deferred to 47-2c/d) | None in Phase 1; known to the dispatcher (ADR-0034) |
| `PackageSaleRequested` | `orders` acceptance, in the same transaction as the `pending` request | worker `orders` `package-sale` processor; id-only `{ sale_request_id }`, envelope `aggregateType='package_sale_request'`, `aggregateId` = request id and company in the envelope (ADR-0034 addendum 2026-11-11, spec 058 FR-018) |
| `PackageImportCommitRequested` | `orders` commit request (47-2d; emitted by `POST …/packages/import/commits`), in the same transaction that sets the package preview `commit_requested` | worker `orders`: registers the per-company `package-import-recovery` sweep, then transports `package-import-commit` after the outbox claim commits; id-only `{ preview_id }`, envelope `aggregateType='import_preview'`, `aggregateId` = preview id (ADR-0034 addendum 2026-11-20, ADR-0018, spec 058 row 47-2c) |
| `BusinessLogoChanged` | `settings` (`set-business-logo`, 27h-4) | worker `files` retire consumer (27h-3, ADR-0046) |
| `CommissionPeriodRepairSaved` | `commissions` (`repair-commission-period`, 55-2f), in the same transaction as the repair version, the corrections, the block update and the audit entry | None; known to the dispatcher. Ids and the block's outcome only (no plan content, amounts or personal data); not one of the six counted types of ADR-0012 and never re-runs a correction (spec 059 FR-047). Deploy the worker before the API: an older worker retries an unknown type with backoff and parks it (`apps/worker/src/outbox/deliver.ts`) |
| `CompanyCreated` | `identity` | `staff` (worker seeds the recommended document types, ADR-0031, and registers the not-clocked-in schedule, ADR-0037); worker `commissions` (`commissions.reminder-schedule`) registers the per-company commission-statement reminder schedule, ADR-0061 §2 and FR-053 |
| `ServiceLineChanged`                                                        | `orders`        | worker `commissions` consumer `commissions.project-inputs` (50-1), `customers`; worker `orders` (35d price/discount-edit bell — only when the optional `change.kind` is `PRICE_DISCOUNT_EDIT`; ADR-0044); worker `orders` also consumes `change.kind` `LINE_CANCELLED` (row 37 cancel bell; ADR-0044 addendum); worker `orders` also consumes `change.kind` `PERFORMERS_CHANGE` (row 37b bell; ADR-0044 addendum) |
| `LateServiceSessionNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, permanent session ledger; no realtime until Phase 2 (ADR-0041 35b-2) |
| `ServiceLineEditNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per saved edit of a line (ledger `(line, revision)`), no realtime until Phase 2 (ADR-0044) |
| `ServiceLineCancelNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per cancelled line (ledger `(line, revision)`), no realtime until Phase 2 (ADR-0044 addendum) |
| `ServiceLinePerformersNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per changed line (ledger `(line, revision)`), no realtime until Phase 2 (ADR-0044 addendum) |
| `DiscountApprovalRequested` | `orders` | worker `orders` (057-3 bell consumer `orders.discount-approval-notice-v1`, ledger `(company_id, request_id)`); emitted once per stored discount-approval request, in its transaction; rejects and consumption emit no event (ADR-0051) |
| `DiscountApprovedByPerformer` | `orders` | worker `orders` (owner bell); emitted in the approval transaction only when the approver is linked to a performer of an approved proposal (DA-Q3, ADR-0051) |
| `DiscountSelfApprovalNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per flagged approval transaction, to the roles of the kind's effective alert rule covering the branch (by default every active owner; spec 057 D-19, ADR-0051, DA-Q11) |
| `DiscountApprovalNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per request to every effective `approve:discounts:branch` holder at the branch except the requester (PP-15.2), no realtime until Phase 2 (ADR-0051) |
| `ServiceSessionRecorded` | `orders` | worker `commissions` consumer `commissions.project-inputs` (50-1), `customers` (59); worker `orders` (35b-2 late bell); one batch of accepted revision-1 lines on creation (ADR-0041) |
| `ServiceSessionLinesAdded` | `orders` | worker `orders` (35b-2 late bell); worker `commissions` consumer `commissions.project-inputs` (50-1), `customers` (59); newly appended revision-1 lines only for the same visit (ADR-0041) |
| `PackageSaleChanged`                                                        | `orders`        | worker `commissions` consumer `commissions.project-inputs` (50-4); registered by the consumer since 50-4, so the six-type retained replay delivers and marks it |
| `PackageRefundRecorded` | `orders` (the refund transaction, for every refund — sold or imported) | worker `orders` (46-3 refund bell consumer `orders.package-refund-notice-v1`); the payload carries the package, the sessions, the amount, the branch and the date — never the reason, the customer's phone or name (FR-056; ADR-0044 addendum) |
| `PackageRefundNoticeRequested` | `orders` | `notifications` existing IN_APP storage, groups ≤100, one bell per refund (ledger `(company_id, refund_id)`), the four scoped manager roles and the refunder included, zero recipients is a durable decision, no realtime until Phase 2 (FR-056; ADR-0044 addendum) |
| `SessionTipsChanged`                                                        | `orders`        | worker `commissions` consumer `commissions.project-inputs` (50-2b card 2)                         |
| `RatingRequestReady`                                                        | `customers`     | `notifications`                                                                                   |
| `RatingClaimsDiscoveryRequested` | customers migration data step | worker `customers` claim-registration transport only when active (59b-2c, PP-96); independent `rating_claims_discovery` aggregate, empty payload; production remains dormant |
| `LowRatingSubmitted` | `customers` (API submit transaction, 61-1i) | worker `customers` consumer `request-low-rating-notice` (61-1h); `{ schema_version: 1, rating_id, request_id, business_id, branch_id, stars }`, aggregate `rating`/`rating_id` (ADR-0010 addendum A-2, spec 060 D-B9) |
| `LowRatingReceived` | worker `customers` (emitter moved from the API module, ADR-0010 addendum A-2) | `notifications` |
| `AttendanceExceptionRaised`                                                 | `staff` (worker missed-out job, ADR-0032) | `notifications` (in-app managers by the `ATTENDANCE_EXCEPTION` rule; no row when it resolves to nobody, 62-2d) |
| `ShiftNotClockedIn` | `staff` (worker not-clocked-in job, ADR-0037) | `notifications` (in-app managers by the interim rule; PR 62 replaces the rule) |
| `ShiftBreakNotReturned` | `staff` (worker not-clocked-in job, break detector, spec 041 BW-Q5) | `notifications` (in-app managers by the same interim rule; PR 62 replaces the rule) |
| `ShiftEndsSoon` | `staff` (worker detector, spec 064 row 28c; emitted from sub-PR 064-3) | `notifications` (one PUSH recipient, the employee herself, rendered in each of her subscriptions' language by the `shift_ends_soon` push template; ADR-0053, ADR-0052) |
| `AttendanceChangeRequested` / `AttendanceChangeDecided` | `staff` | `notifications` (in-app holders of decide:attendance-change:company / the requester, ADR-0040) |
| `DocumentExpiring`                                                          | `staff`         | `notifications` (in-app holders of `read:files:business` by the `DOCUMENT_EXPIRING` rule, once per notice when its recipients are attached, 62-2d) |
| `StatementAwaitingReview`                                                   | `commissions`   | `notifications`                                                                                   |
| `StatementAwaitingApproval`                                                 | `commissions`   | `notifications`                                                                                   |
| `CommissionCorrectionBlockedNoticeRequested` | `commissions` (55-2d; only when the open block is first recorded, one event per group of at most 100 holders of `manage:commission-plans:business`, in the block's transaction; CM-54) | `notifications` existing IN_APP storage, groups ≤100, payload carries the source month only — no amount, no employee name (CS-Q19 = PP-17.7) |
| `CommissionEventParkedNoticeRequested` | worker `commissions` (after the dispatcher commits the park of a counted commission event, one event per group of at most 100 company owners, in the alert's own transaction) | `notifications` existing IN_APP storage, groups ≤100, payload carries the parked event's type and id only — no payload, no amount, no employee name (ADR-0012 §3, A4) |

The worker `catalog` module lives at `apps/worker/src/modules/catalog`, owns the `service-import-commit` and `service-import-recovery` jobs and the `service-category-closing` job (32b-cat-2-worker), and is wired at `apps/worker/src/main.ts`. Its imports follow the existing `catalog: [tenancy]` entry for both applications. No code registers `ServiceImportCommitRequested` before sub-PR 32b-3.

**Two consumers by default.** Every event has its business handler **and** the `realtime` publisher (`06` §5.10). That is what guarantees a screen never shows something that didn't actually commit.

> The Phase 1 rows (ADR-0010) are the exception: realtime is out of scope this phase — screens poll (the PRD's Phase 1 exception, closed by P2-T8) — so they list their business consumers only, and the `realtime` publisher joins them when it ships. Payload identities and per-row `revision` convergence live in ADR-0010 and SPEC §3.

PR #128 recovery migration re-queues only unpublished `SalaryChanged`, `LeaveRequested`, `LeaveCancelled`, `LeaveApproved`, `LeaveRejected`, `LeaveRevoked` and `EmployeePasskeyBound` rows that are parked or have attempts >= 10 (the dispatcher's default maximum), including rows whose final claim lease is still held. It resets retries and the lease so known events publish without effects and release later events for the same aggregate.

**Consumers are idempotent**, deduped by `event_id`. Redelivery is harmless, and replay is a supported recovery tool.

---

### Package preview request (47-1a)

`PackageImportPreviewRequested` is an orders-published, id-only event carrying
`{ preview_id }`; company identity comes from the outbox envelope. The intended
consumer is worker orders in 47-1b. **No runtime consumer/known-type registration exists
in 47-1a**, and its request controller is unregistered in production. Registration and
production producer activation land together in 47-1b. This is preview work only;
The financial commit landed in 47-2b and its worker transport and recovery sweep in 47-2c
(`PackageImportCommitRequested`, row above); the API producer landed in 47-2d. See ADR-0034's
2026-11-05 request addendum, its 2026-11-20 addendum and spec 058.

## 5. The `reporting` exception

`modules/reporting/queries/sql/*.sql` is the **only** place allowed to join across bounded contexts (orders × staff × inventory in one statement).

This is a deliberate trade, fenced into one folder so the cost stays visible (`CLAUDE.architecture.md` §7.3):

- It is what makes the owner dashboard fast.
- It is also the thing that would have to be rebuilt as a separate read database if the monolith is ever split.

Rules for that folder: read-only, never writes, imports no module, and every file has an `EXPLAIN ANALYZE` test plus its indexes documented in `docs/reporting-queries.md`.

---

## 6. Machine-readable source (what the CI script reads)

<!-- prettier-ignore -->
```yaml
# docs/module-map.yaml — keep in sync with the tables above; the script reads THIS.
imports:
  tenancy: []
  notifications: []
  kitchen: []
  reporting: []
  identity: [tenancy]
  settings: [tenancy, identity, files]
  files: [tenancy]
  platform: [tenancy]
  catalog: [tenancy]
  customers: [tenancy, settings, staff, identity]
  expenses: [tenancy]
  inventory: [tenancy]
  orders: [tenancy, catalog, customers, staff, identity, settings, files]
  payments: [tenancy]
  appointments: [tenancy]
  channels: [tenancy]
  staff: [tenancy, identity, files, settings]
  realtime: [identity]
  cash: [identity]
  commissions: [staff, settings]
  loyalty: [customers]

packages_restricted:
  auth: [identity]
  payments: [payments]
  storage: [files]
  notifications: [notifications]
  documents: [reporting]
  commissions-engine: [commissions]
  commissions-posting: [commissions]

# Application composition roots may wire restricted packages (ADR-0018); never a business-module permission.
composition_roots:
  auth: [apps/api/src/app.ts, apps/api/src/app-dependencies.ts, apps/api/src/main.ts, apps/worker/src/worker.ts, apps/worker/src/start-optional-capabilities.ts, apps/worker/src/otp-delivery.ts, apps/worker/src/rating-token-capability.ts, apps/api/src/password-reset-startup.ts]
  staff-otp-db: [packages/auth/src/staff-otp/api.ts, packages/auth/src/password-reset-otp/api.ts, packages/auth/src/staff-pin-reset/api.ts, packages/auth/src/staff-otp/execution.ts, packages/auth/src/config.ts, packages/auth/src/auth-session-primitives.ts, packages/auth/src/personal-sessions.ts, packages/auth/src/approve-phone-binding.ts, packages/auth/src/staff-access-users.ts, packages/auth/src/operator/staging-staff-identity.ts]
  rating-token: [apps/worker/src/rating-token-capability.ts]
  platform-whatsapp-db: [apps/api/src/main.ts, apps/worker/src/start-optional-capabilities.ts]
  platform-email-db: [apps/api/src/main.ts, apps/api/src/email-feedback-startup.ts, apps/worker/src/start-optional-capabilities.ts, apps/worker/src/modules/notifications/email-startup.module.ts]
  notifications: [apps/api/src/app.ts, apps/api/src/app-dependencies.ts, apps/api/src/main.ts, apps/api/scripts/bind-phone.ts, apps/api/scripts/staging-staff-user.ts, apps/api/src/password-reset-startup.ts, apps/worker/src/worker.ts, apps/worker/src/start-optional-capabilities.ts, apps/worker/src/otp-delivery.ts]
  documents: [apps/worker/src/main.ts]

# Every VALUE a module imports from another module's index.ts is one of these (type-only imports need only the
# arrow above). §3.1: the one synchronous write. A read port's adapter calling another module's exported read is
# added under reads, one line per symbol, in the PR that introduces it.
# ADR-0010 addendum 2026-10-21 (spec 060 A-0): customers/staff/commissions -> settings are read-only arrows for the
# StaffColumnsPort/AlertRulesPort adapters; each reads line lands with its adapter: 57c-1 (all four StaffColumnsPort
# adapters), 62-2, 62-2b, 62-2c, 62-3 and 61-1 (AlertRulesPort adapters); 62-1 adds the storage and reader only.
# 59-1 adds customers -> tenancy.branchScheduleHours with worker customers' BranchScheduleHoursPort adapter.
# 59b-2 adds customers -> staff.readEmployeeDisplayNames (the performer's first name for the rating message) and
# customers -> tenancy.businessNames (the business name in the same message) with worker customers' adapters
# (ADR-0010 addendum 2026-10-31).
sync_writes:
  - identity -> tenancy.registerCompany @ apps/api/src/modules/identity/persistence/tenancy-company-registry.adapter.ts
  - staff -> identity.grantStaffMembership @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.saveTemporaryStaffPin @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.saveTemporaryStaffPin @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.provisionStaffUser @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.cancelStaffUser @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.changeStaffUserPhone @ apps/api/src/modules/staff/persistence/staff-access-phone.adapter.ts
  - staff -> identity.clearStaffPin @ apps/api/src/modules/staff/persistence/staff-access-phone.adapter.ts
  - staff -> identity.saveTemporaryStaffPin @ apps/api/src/modules/staff/persistence/staff-access-phone.adapter.ts
  - staff -> identity.endStaffMembership @ apps/api/src/modules/staff/persistence/staff-access-stop.adapter.ts
  - staff -> identity.endExtraStaffMembership @ apps/api/src/modules/staff/persistence/staff-access-stop.adapter.ts
  - staff -> identity.deleteStaffUserSessions @ apps/api/src/modules/staff/persistence/staff-access-stop.adapter.ts
  - staff -> identity.moveStaffMembershipToBranch @ apps/api/src/modules/staff/persistence/employee-access-branch-follow.ts
  - staff -> identity.endExtraStaffMembership @ apps/api/src/modules/staff/persistence/employee-access-branch-follow.ts
  - staff -> identity.applyStaffAccessOverrides @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.grantStaffMembership @ apps/api/src/modules/staff/persistence/staff-access-extra-branches.ts
  - staff -> identity.staffAccessGrantedEvent @ apps/api/src/modules/staff/persistence/staff-access-extra-branches.ts
reads:
  - orders -> staff.readOwnEmployee @ apps/api/src/modules/orders/persistence/own-work-context.adapter.ts
  - orders -> identity.readOwnServiceSessionsAccess @ apps/api/src/modules/orders/persistence/own-work-context.adapter.ts
  - orders -> identity.lockPackageExtensionAccess @ apps/api/src/modules/orders/persistence/package-extension.transactions.ts
  - orders -> identity.readPackageExtensionAccess @ apps/api/src/modules/orders/persistence/package-extension.transactions.ts
  - orders -> identity.lockPackageSaleAccess @ apps/api/src/modules/orders/persistence/package-sale-request.transactions.ts
  - orders -> identity.readPackageSaleAccess @ apps/api/src/modules/orders/persistence/package-sale-request.transactions.ts
  - orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/package-sale-request.transactions.ts
  - orders -> identity.lockPackageRefundAccess @ apps/api/src/modules/orders/persistence/package-refund.transactions.ts
  - orders -> identity.readPackageRefundAccess @ apps/api/src/modules/orders/persistence/package-refund.transactions.ts
  - orders -> identity.readPackageRefundAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> settings.readImportedRefundsEnabled @ apps/api/src/modules/orders/persistence/package-refund.transactions.ts
  - orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/package-refund.transactions.ts
  - orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/package-extension.transactions.ts
  - orders -> tenancy.describeWorkspaces @ apps/api/src/modules/orders/persistence/own-work-context.adapter.ts
  - orders -> tenancy.activeBusinessTimeZone @ apps/api/src/modules/orders/persistence/own-work-context.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/personal-branches.adapter.ts
  - staff -> identity.personalMemberships @ apps/api/src/modules/staff/persistence/personal-branches.adapter.ts
  - orders -> files.documentFileFacts @ apps/worker/src/modules/orders/persistence/package-preview.transactions.ts
  - orders -> catalog.readPackageImportServices @ apps/worker/src/modules/orders/persistence/package-preview.transactions.ts
  - orders -> catalog.readPackageCommitServices @ apps/worker/src/modules/orders/persistence/package-import-commit.transactions.ts
  - orders -> catalog.readPackageTypeForSale @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> catalog.lockSessionServicesForSale @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> staff.lockPackageSeller @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> staff.readPackageSeller @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> customers.packageSaleCustomerExists @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> tenancy.packageSalePlace @ apps/worker/src/modules/orders/persistence/package-sale.scope.ts
  - orders -> customers.readPackageImportCustomers @ apps/worker/src/modules/orders/persistence/package-preview.transactions.ts
  - staff -> identity.readOwnAttendanceAccess @ apps/api/src/modules/staff/persistence/own-attendance-context.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/own-attendance-context.adapter.ts
  - staff -> tenancy.activeBusinessTimeZone @ apps/api/src/modules/staff/persistence/own-attendance-context.adapter.ts
  - orders -> files.documentFileFacts @ apps/api/src/modules/orders/persistence/package-import-request.transactions.ts
  - orders -> identity.readPackageImportAccess @ apps/api/src/modules/orders/persistence/package-import-request.transactions.ts
  - orders -> identity.readPackageImportCommitAccess @ apps/api/src/modules/orders/persistence/package-import-commit.transactions.ts
  - orders -> catalog.readPackageImportTemplateServices @ apps/api/src/modules/orders/persistence/package-import-template.transactions.ts
  - orders -> identity.readPackageImportAccess @ apps/api/src/modules/orders/persistence/package-import-template.transactions.ts
  - orders -> staff.readSessionPerformerOptions @ apps/api/src/modules/orders/persistence/session-performer-options.adapter.ts
  - orders -> catalog.readSessionServiceOptions @ apps/api/src/modules/orders/persistence/session-service-options.adapter.ts
  - orders -> identity.readServiceSessionAccess @ apps/api/src/modules/orders/persistence/recording-context.adapter.ts
  - orders -> settings.readEffectiveDiscountLimit @ apps/api/src/modules/orders/persistence/recording-context.adapter.ts
  - orders -> identity.readServiceSessionReadAccess @ apps/api/src/modules/orders/persistence/session-read-access.adapter.ts
  - orders -> identity.readDiscountApprovalListAccess @ apps/api/src/modules/orders/persistence/session-read-access.adapter.ts
  - orders -> identity.branchManagerRecipients @ apps/worker/src/modules/orders/persistence/branch-manager-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/branch-manager-recipients.adapter.ts
  - orders -> tenancy.branchPlace @ apps/worker/src/modules/orders/persistence/branch-place.adapter.ts
  - customers -> tenancy.branchScheduleHours @ apps/worker/src/modules/customers/persistence/branch-schedule-hours.adapter.ts
  - customers -> tenancy.businessNames @ apps/worker/src/modules/customers/persistence/business-names.adapter.ts
  - customers -> staff.readEmployeeDisplayNames @ apps/worker/src/modules/customers/persistence/performer-name.adapter.ts
  - customers -> settings.alertRule @ apps/worker/src/modules/customers/persistence/alert-rule.adapter.ts
  - customers -> identity.branchManagerRecipients @ apps/worker/src/modules/customers/persistence/low-rating-recipients.adapter.ts
  - customers -> identity.ratingCommentReaders @ apps/worker/src/modules/customers/persistence/low-rating-recipients.adapter.ts
  - customers -> tenancy.branchPlace @ apps/worker/src/modules/customers/persistence/low-rating-place.adapter.ts
  - customers -> tenancy.companyOpen @ apps/worker/src/modules/customers/persistence/low-rating-place.adapter.ts
  - orders -> identity.branchManagerRecipients @ apps/worker/src/modules/orders/persistence/price-edit-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/price-edit-recipients.adapter.ts
  - orders -> tenancy.branchPlace @ apps/worker/src/modules/orders/persistence/price-edit-place.adapter.ts
  - orders -> identity.branchManagerRecipients @ apps/worker/src/modules/orders/persistence/performers-change-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/performers-change-recipients.adapter.ts
  - orders -> tenancy.branchPlace @ apps/worker/src/modules/orders/persistence/performers-change-place.adapter.ts
  - orders -> identity.discountApproverRecipients @ apps/worker/src/modules/orders/persistence/discount-approval-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/discount-approval-recipients.adapter.ts
  - orders -> tenancy.branchPlace @ apps/worker/src/modules/orders/persistence/discount-approval-place.adapter.ts
  - orders -> identity.branchManagerRecipients @ apps/worker/src/modules/orders/persistence/discount-self-approval-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/discount-self-approval-recipients.adapter.ts
  - orders -> identity.branchManagerRecipients @ apps/worker/src/modules/orders/persistence/line-cancel-recipients.adapter.ts
  - orders -> tenancy.companyOpen @ apps/worker/src/modules/orders/persistence/line-cancel-recipients.adapter.ts
  - orders -> tenancy.branchPlace @ apps/worker/src/modules/orders/persistence/line-cancel-place.adapter.ts
  - orders -> settings.alertRule @ apps/worker/src/modules/orders/persistence/alert-rule.adapter.ts
  - orders -> staff.employeeNamesByUser @ apps/api/src/modules/orders/persistence/editor-name.adapter.ts
  - orders -> identity.lockServiceSessionEditAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.readServiceSessionEditAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.lockServiceSessionCancelAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.readServiceSessionCancelAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.lockServiceSessionPerformersAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.readServiceSessionPerformersAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.readPackageExtensionAccess @ apps/api/src/modules/orders/persistence/session-edit-access.adapter.ts
  - orders -> identity.lockDiscountApprovalAccess @ apps/api/src/modules/orders/persistence/discount-approval-access.adapter.ts
  - orders -> identity.readDiscountApprovalAccess @ apps/api/src/modules/orders/persistence/discount-approval-access.adapter.ts
  - orders -> identity.lockActiveDeviceBusiness @ apps/api/src/modules/orders/persistence/discount-pin-fence.adapter.ts
  - orders -> identity.lockApproverPinRevision @ apps/api/src/modules/orders/persistence/discount-pin-fence.adapter.ts
  - orders -> identity.readActiveDeviceBusiness @ apps/api/src/modules/orders/persistence/discount-pin-fence.adapter.ts
  - orders -> catalog.readSessionServices @ apps/api/src/modules/orders/persistence/catalog-reader.adapter.ts
  - orders -> catalog.readPackageTypeForSale @ apps/api/src/modules/orders/persistence/catalog-reader.adapter.ts
  - orders -> customers.readSessionCustomer @ apps/api/src/modules/orders/persistence/customer-lookup.adapter.ts
  - orders -> staff.readSessionPerformers @ apps/api/src/modules/orders/persistence/performer-check.adapter.ts
  - orders -> settings.readEffectiveDiscountLimit @ apps/api/src/modules/orders/persistence/discount-limit.adapter.ts
  - orders -> settings.readStaffColumns @ apps/api/src/modules/orders/persistence/staff-columns.adapter.ts
  - commissions -> settings.readStaffColumns @ apps/api/src/modules/commissions/persistence/staff-columns.adapter.ts
  - commissions -> settings.readAlertRule @ apps/api/src/modules/commissions/persistence/commission-alert-rule.adapter.ts
  - commissions -> settings.alertRule @ apps/worker/src/modules/commissions/persistence/alert-rule.adapter.ts
  - customers -> settings.readStaffColumns @ apps/api/src/modules/customers/persistence/staff-columns.adapter.ts
  - customers -> tenancy.businessNames @ apps/api/src/modules/customers/persistence/business-names.adapter.ts
  - customers -> tenancy.businessNamesByIds @ apps/api/src/modules/customers/persistence/workspace-names.adapter.ts
  - customers -> tenancy.describeWorkspaces @ apps/api/src/modules/customers/persistence/workspace-names.adapter.ts
  - customers -> tenancy.businessCountry @ apps/api/src/modules/customers/persistence/workspace-names.adapter.ts
  - customers -> staff.readOwnEmployee @ apps/api/src/modules/customers/persistence/own-rating-context.adapter.ts
  - customers -> identity.readOwnRatingsAccess @ apps/api/src/modules/customers/persistence/own-rating-context.adapter.ts
  - customers -> tenancy.activeBusinessTimeZone @ apps/api/src/modules/customers/persistence/own-rating-context.adapter.ts
  - customers -> tenancy.describeWorkspaces @ apps/api/src/modules/customers/persistence/own-rating-context.adapter.ts
  - customers -> identity.readRatingsReadAccess @ apps/api/src/modules/customers/persistence/ratings-list-reads.adapter.ts
  - customers -> tenancy.describeWorkspaces @ apps/api/src/modules/customers/persistence/ratings-list-reads.adapter.ts
  - customers -> tenancy.businessTimeZone @ apps/api/src/modules/customers/persistence/ratings-list-reads.adapter.ts
  - customers -> staff.readEmployeeDisplayNames @ apps/api/src/modules/customers/persistence/ratings-list-reads.adapter.ts
  - staff -> settings.readStaffColumns @ apps/api/src/modules/staff/persistence/staff-columns.adapter.ts
  - staff -> settings.readAlertRule @ apps/api/src/modules/staff/persistence/attendance-change-alert-rule.adapter.ts
  - staff -> settings.alertRule @ apps/worker/src/modules/staff/persistence/alert-rule.adapter.ts
  - orders -> identity.lockServiceSessionAccess @ apps/api/src/modules/orders/persistence/session-record-access.adapter.ts
  - orders -> identity.readServiceSessionAccess @ apps/api/src/modules/orders/persistence/session-record-access.adapter.ts
  - orders -> tenancy.activeBusinessTimeZone @ apps/api/src/modules/orders/persistence/session-place.adapter.ts
  - orders -> tenancy.activeSessionPlace @ apps/api/src/modules/orders/persistence/session-place.adapter.ts
  - orders -> tenancy.activeBusinessTimeZone @ apps/api/src/modules/orders/persistence/session-recovery.adapter.ts
  - orders -> tenancy.describeWorkspaces @ apps/api/src/modules/orders/persistence/session-place.adapter.ts
  - orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/session-place.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/attendance-board-context.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/employee-app-link-names.adapter.ts
  - staff -> tenancy.attendanceBranch @ apps/api/src/modules/staff/persistence/manual-session-context.adapter.ts
  - staff -> identity.lockAttendanceExceptionAccess @ apps/api/src/modules/staff/persistence/attendance-change-context.adapter.ts
  - staff -> identity.readAttendanceChangeAccess @ apps/api/src/modules/staff/persistence/attendance-change-context.adapter.ts
  - staff -> identity.readAttendanceChangeApprovers @ apps/api/src/modules/staff/persistence/attendance-change-context.adapter.ts
  - staff -> identity.readBranchRoleHolders @ apps/api/src/modules/staff/persistence/attendance-change-alert-rule.adapter.ts
  - staff -> identity.teamAlertRecipientContacts @ apps/api/src/modules/staff/persistence/attendance-change-alert-rule.adapter.ts
  - orders -> identity.teamAlertRecipientContacts @ apps/worker/src/modules/orders/persistence/team-contacts.adapter.ts
  - customers -> identity.teamAlertRecipientContacts @ apps/worker/src/modules/customers/persistence/team-contacts.adapter.ts
  - staff -> identity.teamAlertRecipientContacts @ apps/worker/src/modules/staff/persistence/team-contacts.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/attendance-change-context.adapter.ts
  - staff -> identity.personalMemberships @ apps/api/src/modules/staff/persistence/attendance-context.adapter.ts
  - staff -> tenancy.attendanceBranch @ apps/api/src/modules/staff/persistence/attendance-context.adapter.ts
  - staff -> identity.lockPasskeyAccess @ apps/api/src/modules/staff/persistence/manager-passkey-access.adapter.ts
  - staff -> identity.readPasskeyAccess @ apps/api/src/modules/staff/persistence/manager-passkey-access.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/manager-passkey-access.adapter.ts
  - staff -> identity.lockLeaveAccess @ apps/api/src/modules/staff/persistence/leave-context.adapter.ts
  - staff -> identity.readLeaveAccess @ apps/api/src/modules/staff/persistence/leave-context.adapter.ts
  - staff -> identity.lockAttendanceExceptionAccess @ apps/api/src/modules/staff/persistence/attendance-exception-context.adapter.ts
  - staff -> identity.readAttendanceExceptionAccess @ apps/api/src/modules/staff/persistence/attendance-exception-context.adapter.ts
  - staff -> identity.lockAttendanceExceptionAccess @ apps/api/src/modules/staff/persistence/attendance-correction-context.adapter.ts
  - staff -> identity.readAttendanceCorrectionAccess @ apps/api/src/modules/staff/persistence/attendance-correction-context.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/leave-context.adapter.ts
  - staff -> identity.personalMemberships @ apps/api/src/modules/staff/persistence/personal-employee.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/personal-employee.ts
  - staff -> identity.scheduleAccess @ apps/api/src/modules/staff/persistence/schedule-context.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/schedule-context.adapter.ts
  - staff -> identity.lockEmployeeSalaryAccess @ apps/api/src/modules/staff/persistence/employee-salary-access.adapter.ts
  - staff -> identity.readEmployeeSalaryAccess @ apps/api/src/modules/staff/persistence/employee-salary-access.adapter.ts
  - staff -> identity.lockEmployeeSalaryAccess @ apps/api/src/modules/staff/persistence/employee-iban-access.adapter.ts
  - staff -> identity.readEmployeeSalaryAccess @ apps/api/src/modules/staff/persistence/employee-iban-access.adapter.ts
  - staff -> identity.readEmployeeBranchAccess @ apps/api/src/modules/staff/persistence/employee-iban-access.adapter.ts
  - staff -> identity.lockEmployeeHoursAccess @ apps/api/src/modules/staff/persistence/employee-default-shifts.adapter.ts
  - staff -> identity.readEmployeeHoursAccess @ apps/api/src/modules/staff/persistence/employee-default-shifts.adapter.ts
  - staff -> identity.lockEmployeeNumberAccess @ apps/api/src/modules/staff/persistence/set-employee-number.adapter.ts
  - staff -> identity.readEmployeeNumberAccess @ apps/api/src/modules/staff/persistence/set-employee-number.adapter.ts
  - staff -> identity.lockEmployeeNumberAccess @ apps/api/src/modules/staff/persistence/set-employee-number-start.adapter.ts
  - staff -> identity.readEmployeeNumberCompanyAccess @ apps/api/src/modules/staff/persistence/set-employee-number-start.adapter.ts
  - settings -> identity.lockBusinessDiscountAccess @ apps/api/src/modules/settings/persistence/business-discount-access.adapter.ts
  - settings -> identity.readBusinessDiscountAccess @ apps/api/src/modules/settings/persistence/business-discount-access.adapter.ts
  - settings -> identity.lockBusinessIdentityAccess @ apps/api/src/modules/settings/persistence/business-identity-access.adapter.ts
  - settings -> identity.readBusinessIdentityAccess @ apps/api/src/modules/settings/persistence/business-identity-access.adapter.ts
  - settings -> identity.lockImportedRefundsAccess @ apps/api/src/modules/settings/persistence/imported-refunds-access.adapter.ts
  - settings -> identity.readImportedRefundsAccess @ apps/api/src/modules/settings/persistence/imported-refunds-access.adapter.ts
  - settings -> identity.lockAlertRulesAccess @ apps/api/src/modules/settings/persistence/alert-rules-store.ts
  - settings -> identity.readAlertRulesAccess @ apps/api/src/modules/settings/persistence/alert-rules-read-access.adapter.ts
  - settings -> identity.lockMembershipDiscountSubject @ apps/api/src/modules/settings/persistence/discount-subject-reader.adapter.ts
  - settings -> identity.readMembershipDiscountSubject @ apps/api/src/modules/settings/persistence/discount-subject-reader.adapter.ts
  - settings -> tenancy.businessDiscountScope @ apps/api/src/modules/settings/persistence/discount-subject-reader.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/employee-detail-access.adapter.ts
  - staff -> identity.readEmployeeBranchAccess @ apps/api/src/modules/staff/persistence/employee-context.adapter.ts
  - staff -> identity.readEmployeeBranchAccess @ apps/api/src/modules/staff/persistence/employee-detail-access.adapter.ts
  - staff -> tenancy.employeeWorkplace @ apps/api/src/modules/staff/persistence/employee-context.adapter.ts
  - staff -> tenancy.employeeWorkplace @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> tenancy.attendanceBranch @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> tenancy.attendanceBranch @ apps/api/src/modules/staff/persistence/staff-access-extra-branches.ts
  - staff -> tenancy.businessTimeZone @ apps/api/src/modules/staff/persistence/staff-access-extra-branches.ts
  - staff -> identity.lockEmployeeCreationAccess @ apps/api/src/modules/staff/persistence/employee-context.adapter.ts
  - staff -> identity.employeeUserLinkAvailable @ apps/api/src/modules/staff/persistence/employee-context.adapter.ts
  - staff -> identity.readEmployeeDetailAccess @ apps/api/src/modules/staff/persistence/employee-detail-access.adapter.ts
  - identity -> tenancy.describeWorkspaces @ apps/api/src/modules/identity/persistence/workspace-names.adapter.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/tenancy-attendance-branch.adapter.ts
  - staff -> identity.lockDocumentAccess @ apps/api/src/modules/staff/persistence/document-access.adapter.ts
  - staff -> identity.readDocumentAccess @ apps/api/src/modules/staff/persistence/document-access.adapter.ts
  - staff -> tenancy.businessTimeZone @ apps/api/src/modules/staff/persistence/document-access.adapter.ts
  - staff -> files.documentFileFacts @ apps/api/src/modules/staff/persistence/document-files.adapter.ts
  - settings -> files.documentFileFacts @ apps/api/src/modules/settings/persistence/logo-file.adapter.ts
  - staff -> files.documentFileFacts @ apps/api/src/modules/staff/persistence/drizzle-employee-import.ts
  - staff -> identity.readEmployeeManagementAccess @ apps/api/src/modules/staff/persistence/drizzle-employee-import.ts
  - staff -> identity.lockEmployeeManagementAccess @ apps/api/src/modules/staff/persistence/drizzle-employee-import.ts
  - staff -> tenancy.describeWorkspaces @ apps/api/src/modules/staff/persistence/drizzle-employee-import.ts
  - staff -> tenancy.employeeImportBranches @ apps/worker/src/modules/staff/persistence/employee-import.transactions.ts
  - staff -> identity.readAttendanceDeviceAccess @ apps/api/src/modules/staff/persistence/attendance-context.adapter.ts
  - staff -> identity.lockAttendanceDeviceContext @ apps/api/src/modules/staff/persistence/attendance-context.adapter.ts
  - staff -> identity.fenceOperatorSession @ apps/api/src/modules/staff/persistence/card-clock-transactions.ts
  - staff -> identity.staffSessionBinding @ apps/api/src/modules/staff/http/operator-sessions.token.ts
  - staff -> identity.readEmployeeBranchAccess @ apps/api/src/modules/staff/persistence/employee-card-access.adapter.ts
  - staff -> identity.lockEmployeeManagementAccess @ apps/api/src/modules/staff/persistence/employee-card-access.adapter.ts
  - staff -> tenancy.businessTimeZone @ apps/worker/src/modules/staff/persistence/document-expiry.transactions.ts
  - staff -> tenancy.branchPlace @ apps/worker/src/modules/staff/persistence/branch-place.adapter.ts
  - staff -> identity.branchManagerRecipients @ apps/worker/src/modules/staff/persistence/branch-manager-recipients.adapter.ts
  - staff -> tenancy.companyOpen @ apps/worker/src/modules/staff/persistence/branch-manager-recipients.adapter.ts
  - staff -> identity.branchManagerRecipientsStatement @ apps/worker/src/modules/staff/persistence/branch-manager-recipients.adapter.ts
  - staff -> identity.businessPermissionHolders @ apps/worker/src/modules/staff/persistence/file-reader-recipients.adapter.ts
  - staff -> identity.activeMembership @ apps/worker/src/modules/staff/persistence/employee-push-access.ts
  - orders -> identity.readPackageSaleAccess @ apps/api/src/modules/orders/persistence/package-sale-context.adapter.ts
  - orders -> tenancy.packageSalePlace @ apps/api/src/modules/orders/persistence/package-sale-context.adapter.ts
  - orders -> staff.readSessionPerformerOptions @ apps/api/src/modules/orders/persistence/package-sale-context.adapter.ts
  - catalog -> tenancy.packageSalePlace @ apps/api/src/modules/catalog/persistence/package-sale-place.adapter.ts
  - staff -> identity.staffAccessGrantedEvent @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.staffPinSetByOtherEvent @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.staffPinSetByOtherEvent @ apps/api/src/modules/staff/persistence/staff-access-phone.adapter.ts
  - staff -> identity.readStaffAccessAuthority @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.createGrantInvalidator @ apps/api/src/modules/staff/persistence/staff-access.adapter.ts
  - staff -> identity.readStaffAccessAuthority @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.hashStaffPin @ apps/api/src/modules/staff/persistence/staff-access-auth.adapter.ts
  - staff -> identity.readEmployeeDetailAccess @ apps/api/src/modules/staff/persistence/employee-access-reads.adapter.ts
  - staff -> identity.readStaffAccessState @ apps/api/src/modules/staff/persistence/employee-access-reads.adapter.ts
  - staff -> identity.readStaffAccessAuthority @ apps/api/src/modules/staff/persistence/employee-access-reads.adapter.ts
  - staff -> identity.readStaffUser @ apps/api/src/modules/staff/persistence/employee-access-reads.adapter.ts
  - staff -> identity.readStaffAccessOwner @ apps/api/src/modules/staff/persistence/employee-access-reads.adapter.ts
  - staff -> identity.companyOwners @ apps/worker/src/modules/staff/persistence/staff-access-notice-recipients.adapter.ts
  - staff -> tenancy.companyOpen @ apps/worker/src/modules/staff/persistence/staff-access-notice-recipients.adapter.ts
  - staff -> identity.readTemporaryStaffPinSet @ apps/worker/src/modules/staff/persistence/staff-access-notice.repository.ts
  - staff -> identity.readActorRoleSnapshot @ apps/worker/src/modules/staff/persistence/staff-access-notice.repository.ts
```

The check (`pnpm module-map:check`, plan v4 T12b): `docs/module-map.yaml` is generated from this block and must be
current; for every `import` between `modules/*`, the target is the module's `index.ts` **and** the edge appears in
`imports`; every value (not type-only) import across modules is a `sync_writes` or `reads` entry for exactly that
file; a `packages_restricted` package is imported only by its owners; and the graph of imports actually used is
acyclic.

---

## 7. How to change this file

1. Try a **port** first. Try an **event** second. An import arrow is the last resort.
2. If it must be an import, write `docs/adr/NNNN-<title>.md`: what needed the arrow, why a port or event could not serve, and what future extraction of these modules now costs.
3. Update the table **and** the YAML in the same PR.
4. Re-run `pnpm lint:cycles` — an added arrow is the most common way a cycle appears.
