# ADR-0003 — The auth ↔ RLS boundary

- **Status:** Accepted — approved by Waleed on 2026-09-23 (P0-T0 done)
- **Date:** 2026-09-22
- **Task:** Phase 0 · T0 (`docs/specs/phase-0/IMPLEMENTATION-PLAN.md` v3, `docs/PRD.md` P0-T0.1 – P0-T0.8)
- **Blocks:** T4 (roles), T5 (first migration), T9a (identity)

## 0. بالعربي — القرار في صفحة

كل جدول عليه قفل (RLS) بيقول "متوريش غير بيانات الشركة بتاعتك". المشكلة إن وقت الـ login السيستم لسه ميعرفش إنت تبع أنهي شركة، ولو القفل ده على جدول المستخدمين، محدش هيعرف يدخل.

الحل: **3 أنواع جداول**.

- **هوية عامة** (المستخدم، الـ session، الباسورد): من غير قفل الشركة، وليها مستخدم database خاص صلاحياته على الجداول دي بس.
- **الجسر** (`memberships`): قفل على المستخدم نفسه — كل واحد يشوف عضوياته هو بس.
- **بيانات الشركة** (كل حاجة تانية): قفل على الشركة زي ما هو.

وتلات قرارات: الصلاحيات مكانها جدول `memberships` بتاعنا بس (مش plugin الـ organization)، الممنوع (DENY) يكسب دايماً، والشركة وصاحبها يتعملوا في نفس الـ transaction.

---

## 1. Context

`CLAUDE.md` §5 says every DB access goes through `withTenant(companyId, …)`, which sets `app.company_id`, and every tenant table carries an RLS policy on it. Three facts break that rule for authentication:

1. **Login happens before a tenant is known.** Sign-in, session lookup, email verification and password reset run before the server knows — or may trust — any company id.
2. **A user belongs to several companies.** One `company_id` on a user or session row misrepresents that relationship.
3. **Better Auth's adapter does not join our transaction.** Wrapping a request in `withTenant()` does not make Better Auth's own queries run inside it; they use their own connection and see no `app.company_id`.

Scheduling cannot fix this (Codex review of plan v1, finding #1). It is a schema decision, so it is made before the first migration.

## 2. Decision — table classification

Every table falls in exactly one of five groups. A new table is classified in the PR that creates it.

### 2.1 Global identity — no `company_id`, no tenant RLS

Owned by Better Auth and reached **only** through `packages/auth`, on the dedicated `pospay_auth` role (§3).

| Table                        | Created by          | Notes                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `user`                       | core                | + `two_factor_enabled` (two-factor), `phone_number`, `phone_number_verified` (phone-number, when enabled), `phone_binding_approved_at`, `nav_style` (shipped in spec 074 step 12, migrations 0258/0259, §6a)                                                                                                                       |
| `session`                    | core                | + `active_company_id` — a _hint_ only, re-verified on every request (§4)                                                                                                                                                                                                                                                 |
| `account`                    | core                | password hash lives here; never selected by any module                                                                                                                                                                                                                                                                   |
| `passkey` | ADR-0013 PR 20 | Global credential, exact pinned plugin columns; auth-only SELECT/INSERT/UPDATE/DELETE, no REFERENCES/TRIGGER/TRUNCATE; all other runtime roles and PUBLIC denied |
| `verification`               | core                | email / reset tokens                                                                                                                                                                                                                                                                                                     |
| `auth_otp_challenges`        | ADR-0019 PR 6, spec 079 PR-b | global OTP proof — a device-bound staff proof, or (079 PR-b) a `PASSWORD_RESET` email proof with no user session; keyed code MAC only; immutable context; no tenant RLS |
| `auth_notification_attempts` | ADR-0019 PR 6, spec 079 PR-b | hash-only global send ledger for the `WHATSAPP` and (079 PR-b) `EMAIL` channels; PREPARED is non-sendable, irreversible execution fence; no tenant RLS |
| `two_factor`                 | `two-factor` plugin | TOTP secret + backup codes, encrypted at rest                                                                                                                                                                                                                                                                            |
| `platform_grants`            | ours                | global permissions not tied to a company, today only `create:companies:platform` (§3)                                                                                                                                                                                                                                    |
| `platform_roles`             | ours                | the platform staff role codes (P0-T9b.4, provisional per D-07); read by `pospay_auth`, written only by the seed; no permissions until the Platform module (Phase 5) — kept apart from tenant `roles` so no company can assign them                                                                                       |
| `platform_audit_log`         | ours                | audit trail for platform grants and revocations; insert-only, no updates or deletes (§3)                                                                                                                                                                                                                                 |
| `apikey`                     | `api-key` plugin    | created with the plugin in Phase 5 (P5-T7) — in Better Auth 1.7 it is the separate package `@better-auth/api-key`, so installing it earlier would add an unused dependency (ADR-0009, T9b); carries a non-updatable **`company_id` column** and its own scopes (§4 path C) — an API key never bypasses tenant resolution |

**Not enabled:** the `organization` plugin. Its `organization`, `member` and `invitation` tables are not created. See §5.1.

### 2.2 The bridge — RLS keyed on the user, and on the company for administrators

**Every policy in this repository reads the context through two SQL helpers**, never through a raw cast. On a pooled connection a transaction-local setting that was set earlier survives as an empty string, and `''::uuid` raises `22P02` instead of matching nothing:

```sql
CREATE FUNCTION app_company_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT NULLIF(current_setting('app.company_id', true), '')::uuid $$;
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
```

Both are `SECURITY INVOKER` (the default). In addition, **every wrapper sets both settings on every call** — the one they do not use is set to `''` — so no transaction inherits a value from the previous one.

Policies are **split by command**. A combined `FOR ALL` policy is wrong here: `DELETE` never evaluates `WITH CHECK`, and an `UPDATE` could reach a row that is only visible through the user branch.

| Table                  | `FOR SELECT`                                                       | `FOR INSERT / UPDATE / DELETE`                                                       |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `memberships`          | `USING (user_id = app_user_id() OR company_id = app_company_id())` | `USING (company_id = app_company_id())` `WITH CHECK (company_id = app_company_id())` |
| `permission_overrides` | same as `memberships`                                              | same as `memberships`                                                                |

- The **user branch** lets a just-authenticated user list their own companies (via `withUser()`, §3) without already having a company.
- The **company branch** lets an owner or manager administer the memberships of _their_ company inside `withTenant()`. Whether they may is decided by the guard (`manage:memberships:company`), not by RLS.
- Writes are always company-scoped: nobody inserts, changes or deletes a membership outside the current company — not even their own membership in another company, which the SELECT policy lets them _see_.

### 2.3 Global reference data — no RLS, read-only for the app

| Table              | Notes                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `plans`            | platform-level (Phase 0 T5.3)                                                            |
| `permissions`      | the catalogue of `action:resource:scope` strings, **seeded from code** on migrate        |
| `roles`            | system roles have `company_id IS NULL`; custom company roles (Phase 1+) set `company_id` |
| `role_permissions` | carries its role's `owner_key` (below) and `company_id`                                  |

**Referencing a role safely.** A membership must point at a role that is either global or belongs to the membership's own company. A plain `role_id` FK allows another tenant's custom role; a composite FK on the nullable `company_id` is skipped by PostgreSQL whenever a column is `NULL` (`MATCH SIMPLE`), so it proves nothing for global roles. Instead every role has a non-null key that names its owner:

```sql
-- roles
owner_key text GENERATED ALWAYS AS (COALESCE(company_id::text, 'global')) STORED,
UNIQUE (id, owner_key)

-- memberships
role_owner_key text NOT NULL,
FOREIGN KEY (role_id, role_owner_key) REFERENCES roles (id, owner_key),
CHECK (role_owner_key = 'global' OR role_owner_key = company_id::text)

-- role_permissions — stricter: a row belongs to exactly its role's owner
role_owner_key text NOT NULL,
FOREIGN KEY (role_id, role_owner_key) REFERENCES roles (id, owner_key),
CHECK (role_owner_key = COALESCE(company_id::text, 'global'))
```

A membership may _use_ a global role; a tenant may never _extend_ one. On `role_permissions` a row with `company_id = <tenant>` must point at a role owned by that tenant, and only rows with `company_id IS NULL` — which the mutation policy never lets a tenant write — may point at a global role. So the pre-PIN `Device` role cannot gain a money-moving permission inside one tenant.

Both columns are `NOT NULL`, so the FK is always checked; the FK forces `role_owner_key` to be the role's real owner; the `CHECK` then allows only a global role or a role of the same company. The first owner's membership in `onboard-company` references the global Owner role with `role_owner_key = 'global'`. T5 adds a negative test assigning another company's custom role.

`plans` and `permissions` have no RLS, and `pospay_app` has `SELECT` only. `roles` and `role_permissions` mix global and company rows, so they get **split** policies:

| Table                       | `FOR SELECT`                                                  | `FOR INSERT / UPDATE / DELETE`                                                       |
| --------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `roles`, `role_permissions` | `USING (company_id IS NULL OR company_id = app_company_id())` | `USING (company_id = app_company_id())` `WITH CHECK (company_id = app_company_id())` |

A system row has `company_id IS NULL`, so it never satisfies the mutation policy: a tenant can read it but cannot update it, re-home it into its own company, or delete it. T5 adds a negative test for each of the three.

### 2.4 Tenant data — everything else

**The tenant root.** `companies` has **no** `company_id` column: its `id` _is_ the tenant key. Its policies are `FOR SELECT USING (id = app_company_id())` and `FOR INSERT / UPDATE WITH CHECK (id = app_company_id())`, with no `DELETE` grant (companies are closed, never deleted). Every child table's `company_id` references `companies(id)`. This leaves no second column that could disagree with the first.

Every other tenant table is unchanged from `CLAUDE.md` §5: `company_id uuid NOT NULL`, `USING` **and** an explicit `WITH CHECK` on `company_id`, `FORCE ROW LEVEL SECURITY`, tenant-qualified composite foreign keys, reached only through `withTenant()`.

### 2.5 Global messaging control — ADR-0013 Part A, Phase 1 PR 5

`platform_whatsapp_suppressions`, `platform_whatsapp_inbox`, `platform_whatsapp_audit` are
company-independent global messaging control, neither identity nor reference data, without tenant RLS.
They are migration-owned by `pospay_owner`; store platform phone HMAC only, a domain-separated keyed
complete-provider-message digest (never the original id), and UUID-linked finite append-only audit.
`opted_back_in_at` is locked to NULL by a validated CHECK and omitted from all runtime column grants.
There is no expiry/removal/re-subscription; clear only scrubbed inbox JSON after 30 days.

Exact privileges follow ADR-0013 §1: `pospay_notifications` LOGIN and `pospay_suppression_reader`
NOLOGIN are NOSUPERUSER/NOBYPASSRLS/NOINHERIT/NOCREATEDB/NOCREATEROLE/NOREPLICATION, members of
no role. Notifications owns nothing, has CONNECT/schema USAGE, suppression SELECT and column INSERT
(recipient_hash,hash_key_id,source,first_opted_out_at,last_opted_out_at), column UPDATE
(source,last_opted_out_at); inbox SELECT/INSERT and UPDATE
(raw_event,suppression_applied_at,processed_at,enqueue_confirmed_at); audit INSERT only.
Reader has schema USAGE and suppression SELECT only, owns the boolean
`platform_whatsapp_is_suppressed(bytea)` SECURITY DEFINER with `search_path=pg_catalog, pg_temp`,
fully qualified static SQL, non-null 32-byte argument validation and no unrelated reads.
Only `pospay_app` has additional EXECUTE. No PUBLIC/auth/dispatcher EXECUTE or global table grant;
no runtime DELETE/TRUNCATE/REFERENCES/TRIGGER/sequence/schema CREATE/database CREATE/SET ROLE grant.
PR 6 separately grants auth check-function EXECUTE; no such grant ships here.

API/worker roots wire the restricted `packages/db` facade only to notifications; readiness checks
role/ACL/NULL constraint/definer inventory. Intake never accesses tenant data. Authorization calls
only the boolean definer on the existing `pospay_app` Tx, with a fresh READ COMMITTED statement after
acquiring the shared platform-phone advisory lock. Errors fail closed; tenant RLS remains unchanged.

### 2.6 Global operational flags — ADR-0061, spec 059 row 56b-1 (migration 0263)

`operational_recovery_flags` is a global operational table (ADR-0054 §2): an append-only ledger of incident
flags (`id`, `code`, `raised_at`, `cleared_at`, `cleared_by`) with no `company_id`, no tenant RLS, no tenant data and no
personal data. It is neither identity (§2.1), reference data (§2.3) nor tenant data (§2.4), it is owned by the migration
owner, and it never enters the tenant-table inventory. At most one flag per `code` is open (a partial unique index).
The first code is `COMMISSION_REMINDER_SCHEDULES_LOST`.

Access is exactly the `pospay_dispatcher` row of §3: `SELECT` and a column-level `INSERT (id, code, raised_at)` (it can
raise a flag but never insert one already cleared), and `EXECUTE` on two `SECURITY DEFINER` functions, each owned by its
own `NOLOGIN` role that owns that one function and no table. `recovery_company_ids(after_id, page_size)` is owned by
`pospay_recovery_company_reader`, which holds `SELECT (id)` on `companies` through the role-scoped policy
`companies_recovery_select … USING (deleted_at IS NULL)`; the function reads only live company ids, one page at a time.
`clear_reminder_schedules_lost_flag(…)` is owned by `pospay_recovery_flag_clearer`, which holds `SELECT` and
`UPDATE (cleared_at, cleared_by)` on the flag table and `INSERT` on `platform_audit_log`, so the one named incident
of the one reminder code is cleared once, together with its audit row, in a single statement. No runtime role gains
`BYPASSRLS`, no other runtime role touches the table, and the worker's `pospay_dispatcher` holds no grant on
`consumed_events`. See [ADR-0061](0061-commission-reminder-schedule-recovery.md) §1 for the full grant table and
[ADR-0054](0054-commissions-engine-package-recovery-flags-and-read-path.md) §2 for the table.

## 3. Database roles and the restricted wrappers

| Role                                          | Attributes                                                                          | May touch                                                                                                                                                                                                   | Used by                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `pospay_owner`                                | owns every table, runs migrations                                                   | everything                                                                                                                                                                                                  | `pnpm db:migrate` only — never a running container                      |
| `pospay_app`                                  | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, owns nothing                             | tenant + bridge tables under RLS; `SELECT` on `plans` and `permissions`; `SELECT, INSERT, UPDATE, DELETE` on `roles` and `role_permissions` (the split policies in §2.3 decide which rows)                  | `api`, `worker`                                                         |
| `pospay_auth`                                 | `NOSUPERUSER`, `NOBYPASSRLS`, owns nothing                                          | **only** the §2.1 tables, table-level grants; plus `EXECUTE` on `platform_whatsapp_is_suppressed(bytea)` and, from spec 079 PR-b, `platform_email_is_suppressed(bytea)` — never any §2.5 table                                                                                                                                                                | `packages/auth`                                                         |
| `pospay_dispatcher` (added 2026-09-23, T7b)   | `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, owns nothing, member of nothing          | **only** `outbox`: `SELECT`, and `UPDATE` of `published_at`, `attempts`, `last_error`, `next_attempt_at`, `parked_at`; plus `EXECUTE` on the one `SECURITY DEFINER` sweep of expired idempotency keys (T7b) and on the two coverage-proof issuance functions `current_commission_coverage_generation` / `issue_commission_coverage_proof` (ADR-0054 addendum 2026-11-22, migration 0250); and, for the reminder-schedule recovery (ADR-0061, migration 0263), `SELECT` plus column `INSERT (id, code, raised_at)` on `operational_recovery_flags` (§2.6) and `EXECUTE` on `recovery_company_ids` and `clear_reminder_schedules_lost_flag`; it reads the parked `CompanyCreated` rows of `outbox` it already reads and holds no grant on `consumed_events` | the outbox dispatcher in `apps/worker` and the coverage issuance CLI, through its own pool            |
| `pospay_notifications` (ADR-0013 Part A)      | `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, owns nothing, member of nothing | only the three section 2.5 global WhatsApp tables with the exact table/column grants there; never `opted_back_in_at`, DELETE or TRUNCATE                                                                    | API intake and inbound worker, through `createPlatformWhatsappDatabase` |
| `pospay_suppression_reader` (ADR-0013 Part A) | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, member of nothing             | only SELECT on suppression; owns only the boolean SECURITY DEFINER function; `pospay_app` alone may EXECUTE it                                                                                              | function execution on the existing tenant Tx, never a pool login        |
| `pospay_recovery_company_reader` (ADR-0061; migration 0263) | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, member of nothing, with no members | owns exactly `recovery_company_ids(uuid, integer)` and no table; `USAGE` on `public` (no `CREATE`), `SELECT (id)` on `companies` through the policy `companies_recovery_select` (`deleted_at IS NULL`, the only place that column is referenced); only `pospay_dispatcher` may EXECUTE the function | function execution through the dispatcher facade, never a pool login |
| `pospay_recovery_flag_clearer` (ADR-0061; migration 0263) | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, member of nothing, with no members | owns exactly `clear_reminder_schedules_lost_flag(uuid, text, uuid, integer, uuid)` and no table; `USAGE` on `public` (no `CREATE`), `SELECT`, `UPDATE (cleared_at, cleared_by)` on `operational_recovery_flags` and `INSERT` on `platform_audit_log`; only `pospay_dispatcher` may EXECUTE the function | function execution through the dispatcher facade, never a pool login |
| `pospay_coverage_issuer` (ADR-0054 addendum 2026-11-22; migration 0250) | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, member of nothing, with no members | owns exactly the eight coverage functions and no table: the five rule functions (`commission_coverage_required_version`, `current_commission_coverage_generation`, `issue_commission_coverage_proof`, `read_commission_coverage_gate`, `invalidate_commission_coverage`) and the three trigger functions (`refuse_commission_coverage_change`, `refuse_counted_outbox_delete`, `refuse_outbox_truncate`); holds the two tables' only grants (`SELECT`, `INSERT` on `commission_coverage_state`/`commission_coverage_proofs`, column `UPDATE (generation, bumped_at, reason)` on the state) with `USAGE` on `public` and no `CREATE`; `pospay_app` has no table privilege and EXECUTEs only the gate read and the invalidator (plus the version function); `pospay_dispatcher` EXECUTEs only the two issuance functions | function execution on the caller's existing transaction (dispatcher CLI / `withTenant`), never a pool login |
| `pospay_team_contact_reader` (ADR-0003 addendum 2026-11-27; spec 060 row 62b-1) | `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, member of nothing, with no members (provisioned in `bootstrapRoles` before migrations) | owns exactly `team_alert_recipient_contacts(p_company_id uuid, p_user_ids uuid[], p_at timestamptz, p_require_verified_email boolean DEFAULT true)` (`SECURITY DEFINER`, `STABLE`, `NOT LEAKPROOF`) and no table; `USAGE` on `public` (no `CREATE`); `EXECUTE` on `public.app_company_id()`; column-level `SELECT (id, email, email_verified, phone_number, phone_binding_approved_at, staff_access_company_id)` on `public."user"` and `SELECT (company_id, user_id, starts_at, ends_at)` on `public.memberships` through the role-scoped policy `memberships_team_contact_select`; only `pospay_app` may EXECUTE the function | function execution on the caller's existing `withTenant` transaction, never a pool login |

No **runtime** role has `BYPASSRLS`. The platform bypass role stays deferred (review finding #14).

**Bootstrap-owner exception (2026-09-23).** In the compose image `pospay_owner` is the bootstrap superuser, so it
has `BYPASSRLS`. It runs migrations only and never serves a request; `packages/db` refuses any superuser or
`BYPASSRLS` connection at runtime, and the "no `BYPASSRLS`" assertions cover the runtime roles.

> **Amendment (2026-10-09, ADR-0038 — Accepted by the owner).** During the `migrate` step only, a
> migration data step may use this owner connection to read `companies.id` and nothing else, and refuses to run
> unless the role is superuser or `BYPASSRLS`. Every tenant read and write of the step runs as `pospay_app` inside
> `withTenant(companyId, …)`. No runtime role gains `BYPASSRLS` and no grant is added. See
> [ADR-0038](0038-migration-data-steps.md).

> **Amendment (2026-11-24, ADR-0054 addendum 2026-11-22 — accepted by the owner, CS-Q55/CS-Q55-ب, migration 0250).**
> A fourth definer-function exception joins the idempotency sweep and the suppression boolean: the bootstrap
> coverage proof of spec 059. The two tenant tables `commission_coverage_state` and `commission_coverage_proofs`
> keep normal tenant RLS (`FORCE`, tenant key `(company_id, id)`) and carry **no policy for `pospay_app` or
> `PUBLIC`** — `pospay_app` holds no privilege on either table, not even SELECT. Every RUNTIME write goes through
> `SECURITY DEFINER` functions owned by the `NOLOGIN` role `pospay_coverage_issuer`, which owns exactly the
> eight coverage functions (the five rule functions and the three refusing trigger functions) and no table,
> and holds the tables' only grants: `SELECT`, `INSERT` on both and column `UPDATE (generation,
> bumped_at, reason)` on the state. EXECUTE is split as 0250 grants it: `pospay_app` EXECUTEs exactly three —
> `read_commission_coverage_gate`, `invalidate_commission_coverage` and `commission_coverage_required_version` —
> on its existing `withTenant` transaction; `pospay_dispatcher` — extending its
> outbox-only role above — holds `EXECUTE` only on `current_commission_coverage_generation` and
> `issue_commission_coverage_proof`, which the coverage issuance CLI calls; no runtime role is granted EXECUTE on
> the trigger functions (their owner can always execute them). The audited operator switch command
> (`platform:commission-approval`) writes the override, the generation bump and the audit row as the migration
> owner, like `platform:grant`. A data step declared
> `coverage: 'INVALIDATES'` bumps through the invalidator at the start of every of its transactions. No runtime
> role gains `BYPASSRLS` and no new login role. See
> [ADR-0054](0054-commissions-engine-package-recovery-flags-and-read-path.md) §2–§5.

> **Amendment (2026-11-25, ADR-0061 — accepted by the owner, CS-Q53, migration 0263).** A fifth exception joins the
> idempotency sweep, the suppression boolean, the coverage proof and the migration data step: the worker's recovery of the
> commission reminder schedules. `pospay_dispatcher` lists live company ids and clears one named incident through two
> `SECURITY DEFINER` functions owned by `pospay_recovery_company_reader` and `pospay_recovery_flag_clearer`, and raises
> and lists flags of the global table in §2.6 by column-level `INSERT` and `SELECT`. The recovery's own parked-event
> predicate reads `outbox` rows the role already reads; no grant on `consumed_events` and no other grant is added.
> No runtime role gains `BYPASSRLS` and no new login role. See
> [ADR-0061](0061-commission-reminder-schedule-recovery.md) §1.

**`pospay_dispatcher` — the one cross-tenant reader (2026-09-23).** `pospay_app` needs a tenant to read anything, so
it cannot drain every company's outbox. The dispatcher role can, on `outbox` **only**:

- RLS stays forced on `outbox`. Its policies are role-scoped — `FOR SELECT TO pospay_dispatcher USING (true)` and
  `FOR UPDATE TO pospay_dispatcher USING (true) WITH CHECK (true)` — the one documented exception to the rule that
  every policy reads context through `app_company_id()` / `app_user_id()`.
- Column grants make `id` (the event id), `company_id` and `payload` immutable to it.
- It is reached only through a restricted facade in `packages/db` (`createOutboxDispatcherDatabase`) wired by
  `apps/worker`, never from an HTTP handler, and no membership or `PUBLIC` path lets another role acquire it.
- Schema access: an explicit `GRANT USAGE ON SCHEMA public`; `CONNECT` through the database's default `PUBLIC`
  grant. Both belong to the reviewed privilege inventory (plan T5). Handlers apply each event's effect as `pospay_app` inside
  `withTenant(event.company_id)`.
- T7b tests: it reads `outbox` across tenants and nothing else, cannot change the immutable columns, and no
  application role can assume it.

`packages/db` exports `createDatabase({ url, ids })`, which returns exactly four entry points — all transaction-local
(`set_config(…, true)`) — plus `close()`; the underlying client never leaves the package:

```ts
withTenant(companyId, fn, { userId? })  // sets app.company_id (+ app.user_id when a user is acting;
                                        // webhooks and jobs have none)
withUser(userId, fn)                    // sets app.user_id only — for listing one's own memberships
withNewTenant(userId, fn)               // bootstrap only — generates the company id, calls fn(tx, companyId)
withMember(userId, companyId, fn)       // path A in one transaction (PP-7.1) — proves the membership as the user,
                                        // then sets app.company_id and calls fn; null when there is no membership
```

**`withNewTenant` — the onboarding bootstrap.** A new company has no membership yet, so path A (§4) would refuse it, yet the company row and the first membership are RLS-protected writes. `withNewTenant`:

1. generates the company id itself with `IdGenerator` — the caller cannot pass one in;
2. opens a transaction, sets `app.user_id` = the authenticated caller and `app.company_id` = the new id;
3. runs `fn(tx, companyId)` and commits. It does **no** business writes itself: it is context setup only, so `packages/db` knows nothing about tenancy.

Inside `fn`, `onboard-company` performs, in this order:

1. **claim the idempotency key in the `USER` scope** (caller's user id + operation + key) with `INSERT … ON CONFLICT DO NOTHING`, inside the same transaction. A replay finds the completed record and returns the stored response. A concurrent duplicate **waits** on the uncommitted key, then replays the first request's response — or proceeds as the first if that one rolled back; a lock timeout while waiting returns a retryable `409`. There is no persisted `IN_FLIGHT` state (amended 2026-09-23, plan v4 T7). Nothing else has been written yet, so neither can create a second company;
2. `CompanyRegistry.register(tx, company)` — the only insert of the company row;
3. owner membership, `AuditLog` row, `CompanyCreated` outbox event, and the completed idempotency record.

Because the id is generated inside the wrapper and never accepted from outside, `withNewTenant` can only ever address a company that does not exist yet; it cannot be used to enter an existing tenant. It is importable only from `identity`'s `onboard-company` (`no-restricted-imports`).

**Who may call it — platform grants.** Memberships authorize work _inside_ a company; creating a company happens before any membership exists, so it needs a grant that is not tied to a company:

| Table             | Group                  | Columns                                                                                                            | Access                                                                                                                |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `platform_grants` | global identity (§2.1) | `user_id`, `permission` (e.g. `create:companies:platform`), `granted_by`, `granted_at`, `expires_at`, `revoked_at` | read by `pospay_auth` only; written only by `pnpm platform:grant` run as `pospay_owner` — no API writes it in Phase 0 |

- The guard `@RequirePlatform('create:companies:platform')` reads `principal.grants` (§4), which path A fills from the user's active platform grants.
- **Users and grants in Phase 0** are created by two audited operator scripts (plan v4 T9a-3): `platform:create-user` creates a user through Better Auth's server API in `packages/auth` and issues a one-time set-password link; `platform:grant` grants a platform permission. Both write `platform_audit_log`; neither is reachable through the API. Every grant and revocation writes a row to **`platform_audit_log`** — a global table (no `company_id`, no RLS), insert-only for `pospay_owner` and `pospay_auth`, readable only by the owner. `AuditLog` is tenant data and would force the script to invent a company, so platform actions never go there.
- This is the **Phase 0** answer. Whether merchants may later onboard themselves is PRD **D-34**; if they may, a self-serve route gets its own grant and rate limit — it does not reopen this one.
- The `Platform` module and its UI still arrive in Phase 5; T9a ships only the table, the script, the guard and the one permission.

`packages/auth` holds its own pool on `pospay_auth`. No other package can import it (`no-restricted-imports`).

## 4. Request flow and the principal contract

There are **three** credential types, and each binds to a tenant differently. All three end at the same place — a verified `companyId` — and nothing reaches `withTenant()` for business work before that verification.

**A. User session** (admin app, platform):

```
verify session cookie                          packages/auth · pospay_auth · global
─► withUser(userId): active memberships        bridge · user branch
─► requested company (header or session hint)
─► REFUSE unless a membership covers it        ← before any tenant query
─► withTenant(companyId, fn, { userId })       tenant RLS
```

**B. Device token** (POS). A device belongs to exactly one branch of one company, and `devices` is tenant data. The token therefore **names** its tenant and is **proven** inside it:

```
token = pd_<companyId>.<deviceId>.<secret>     issued once by approve-device, stored hashed
─► parse companyId, deviceId                   no DB access yet
─► withTenant(companyId, fn)                   tenant RLS
     load devices WHERE id = deviceId          0 rows if the companyId was forged
     constant-time compare hash(secret) with token_hash; status must be ACTIVE
─► REFUSE on any mismatch — one error for every case, so it is not an oracle
```

A forged `companyId` finds no row, because RLS hides every other company's devices.

**Authorization on a device** has two stages:

1. **Device only** (before a PIN): the principal carries the device's own fixed permission set — the system role `Device` (sync, read the catalog snapshot, register a clock-in). Nothing that moves money.
2. **Device + PIN**: `verify-cashier-pin` resolves an `employeeId`, and the principal takes that employee's **memberships**, filtered to scopes that cover the device's branch. A membership row names **exactly one** holder: `CHECK (num_nonnulls(user_id, employee_id) = 1)`. Employee memberships are ordinary memberships — same roles, same overrides, same DENY-wins rule (§5.2) — so the guard has one code path. If the employee is also linked to a `user`, the user's own memberships are **not** added: a PIN proves who is at the till, not who owns the login.

A PIN never adds a `userId` and never opens `app.`.

**Offline.** While the POS is offline, `verify-cashier-pin` cannot reach the server, and a queued action carrying only `deviceId` and `employeeId` does not prove a PIN was entered. Until the offline operator credential is designed in P2-T9 (device-signed, short-lived, revocable), the server **quarantines** every synced money-moving action that lacks one: it is stored, never applied, and surfaced to a manager. It is never trusted on the device's word and never silently discarded.

**C. API key** (Phase 5 public API). `apikey` is global identity (§2.1), so it is resolved on `pospay_auth`, but it carries a **`company_id` column** — not free-form metadata — fixed at creation and never updatable:

```
verify key hash                                packages/auth · pospay_auth · global
─► companyId = apikey.company_id, scopes from the key
─► withTenant(companyId, fn)                   tenant RLS; the guard checks the key's scopes, not memberships
```

`withUser()` and `withMember()` are used by path A only.

The resolved principal, defined in `packages/auth/src/principal.ts` (T9a):

```ts
type Principal = {
  kind: 'user' | 'device' | 'api-key';
  userId: string | null; // null for a device before a cashier PIN is entered
  employeeId: string | null; // set after a PIN, see §4.2
  companyId: string | null; // verified, never taken from the client; null only before onboarding
  deviceId: string | null;
  memberships: MembershipScope[]; // COMPANY | BUSINESS | BRANCH + scope_id, active window only
  grants: Grant[]; // what the guard actually evaluates — see below
};

type PermissionConstraints = {
  max_pct?: number;
  max_amount?: bigint; // integer mills (1 KWD = 1000n), parsed from non-negative integer mills
  max_variance?: bigint; // integer mills (1 KWD = 1000n)
  backdate_days?: number;
  manual_edit?: boolean;
  max_rows?: number;
  invalid?: boolean; // set when stored constraints JSON is malformed; merge fails closed (null)
};

type Grant = {
  permission: string; // 'action:resource:scope'
  effect: 'ALLOW' | 'DENY'; // DENY entries are kept, never pre-subtracted
  source: 'role' | 'override' | 'device' | 'api-key' | 'platform';
  scopeType: 'PLATFORM' | 'COMPANY' | 'BUSINESS' | 'BRANCH';
  scopeId: string | null;
  constraints?: PermissionConstraints; // carried from role_permissions.constraints when non-empty (#10)
};
```

The guard evaluates `grants` only, so it has one code path for every credential. Each path fills it:

| Path                   | `grants` come from                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A · user               | ALLOW from the role permissions of every active membership; ALLOW **and** DENY from active `permission_overrides`; ALLOW from active `platform_grants` |
| B · device, before PIN | ALLOW from the system `Device` role, at the device's branch                                                                                            |
| B · device + PIN       | the employee's memberships and overrides as in path A, filtered to scopes that cover the device's branch — the `Device` grants are dropped             |
| C · API key            | ALLOW from the key's scopes, at `COMPANY` scope for the key's company                                                                                  |

**Evaluation happens at the request's target scope**, not while building the list, because a broad ALLOW and a narrow DENY must both survive until the guard knows which branch is being touched:

1. collect the grants for the permission whose scope **covers** the target (a company grant covers its businesses and branches; a business grant covers its branches);
2. if any of them is a `DENY` → refuse (§5.2, PRD D-31);
3. else if any is an `ALLOW` → permit;
4. else → refuse (deny by default).

So a business-wide ALLOW with a DENY on branch 3 permits branches 1, 2, 4 and refuses branch 3.

**Grant constraints (`#10`).** `role_permissions.constraints` travels on each `ALLOW` `Grant` as `constraints?: PermissionConstraints` (omitted when `{}`). Monetary limits (`max_amount`, `max_variance`) use `bigint` mills (`1 KWD = 1000n`), never JS `number`. When `evaluateAccess` permits a target and multiple covering `ALLOW` grants carry constraints, they merge with **the most restrictive wins** — matching `DENY` wins (`Math.min` / bigint min across numeric bounds `max_pct`, `max_amount`, `max_variance`, `backdate_days`, `max_rows`; `false` wins over `true` for boolean `manual_edit`). Malformed stored `constraints` produce `{ invalid: true }` and cause `mergeGrantConstraints` to fail closed (`null`), never degrading into an unlimited `ALLOW`. When P2-T7 enforces constraints at an action boundary, over-limit requests route to `approval_requests` (`P2-T7.2`).

### 4.1 Rules

- **Company switching (path A).** The client may _ask_ for any company id. The server honours it only if the user has an active membership in it; otherwise 403 before `withTenant()` is called. `session.active_company_id` is a convenience hint and is re-checked on every request. (T8 proves this with a spy on `withTenant`.)
- **Membership removal** takes effect on the next request: memberships are read per request, and the permission cache in Redis is invalidated on **every** change to `memberships`, `permission_overrides`, `roles`, `role_permissions` and `platform_grants` — for role changes, for every principal holding that role. The mutation and its invalidation are in the same use case; a cache key carries a version so a missed invalidation is bounded by a short TTL, not by the full cache lifetime.
- **Membership window.** `starts_at` / `ends_at` are enforced in the query, not in a nightly job.
- **Device revocation** is rejected on the next contact; a revoked device's unsynced sales are quarantined, never discarded (PRD §8.4).

### 4.2 `employee_ref`

**PR 6 amendment (ADR-0019):** paired-device recovery may use the existing global user as the
`cashier_pins.user_id` holder before Staff ships. Exactly one of user_id/employee_id is set; the user
credential stays tenant data under the existing FORCE RLS and app grants, and auth gets no table access.
This separate online-only proof issues only ADR-0019's restricted STAFF_POS session after effective
device-scope eligibility, never an ordinary app session. The legacy employee-id verification response
remains insufficient to issue a session. Manager reset and employee sign-in record distinct real actors.

`cashier_pins.employee_id` and `memberships.employee_id` point at `staff.employees(id)` once `staff` exists (Phase 1), with a tenant-qualified FK `(company_id, employee_id)`. Until then they are plain columns with no FK, and T9b does not issue PINs to anything but test fixtures. An employee **may** be linked to a `user` (`module-map.md`: `staff → identity`), but a PIN never opens `app.`; it only identifies who is operating an already-approved device.

**PIN hash and lockout (T9b-3, PRD D-08).** The stored hash is `pbkdf2-sha256$<iterations>$<salt>$<hash>` (600 000
iterations, 16-byte salt), made and checked only in `packages/auth`. PBKDF2-SHA256 is chosen over scrypt/argon2
because WebCrypto has it, so the POS can check the same hash offline (P2-T9); the iteration count lives in the hash,
so it can change without breaking old ones. A four-digit PIN has 10 000 values, so the hash's slowness is not the
defence — the Redis lockout is. Three keys per employee, changed only by atomic scripts on Redis's clock: failures (a
15-minute window from the first), reservations (one per comparison in flight, each with its own one-minute deadline),
and the lock. A comparison is reserved before it starts and refused (429) while failures plus live reservations reach
five, so no burst can make a sixth failure possible. A comparison that outlives its reservation changes nothing and
verifies nothing; a crashed one frees its slot on its own deadline, whatever traffic follows. The fifth failure sets
the lock with its own 15 minutes, never extending one that exists, and no PIN verifies while a lock exists.
An unknown employee is compared against a precomputed placeholder hash and counted like a wrong PIN, so neither the
answer nor the time tells who has a PIN. Hashes that reach a device offline
are brute-forceable there; that is accepted and bounded by device approval and revocation, and revisited with the
offline operator credential in P2-T9.

## 5. Decisions on authority

### 5.1 One authorization authority: our `memberships`

Better Auth's `organization` plugin models the same thing as our `memberships` table. Two authorities disagree sooner or later, and the disagreement is a security bug. **`memberships` + `roles` + `permission_overrides` own authorization.** The `organization` plugin is not installed. Better Auth only answers "who is this?" — never "what may they do?".

### 5.2 DENY wins (PRD D-31)

A user's effective permissions are the union of every applicable, active membership's role permissions, minus every applicable DENY override. **Any applicable DENY wins**, at any scope, over any ALLOW. Deny by default when nothing matches.

### 5.3 First-owner bootstrap — `identity` `onboard-company`

A company must never exist without an owner, and `tenancy` must not write into `identity` (not an allowed arrow).

- `onboard-company` is a use case in `identity` (`identity → tenancy` is allowed by `module-map.md`).
- It calls its own `CompanyRegistry` port to insert the company, then inserts the owner membership, then appends `CompanyCreated` to the outbox — all in **one** transaction.
- **This is the one synchronous cross-module write.** `module-map.md` §3 reserves ports for reads and sends every cross-module state change through the outbox. A company without its owner membership must never be observable, so an event cannot serve here. The exception is exactly this call: `identity`'s `CompanyRegistry` adapter → `tenancy`'s exported `registerCompany`, in the caller's transaction. Any other synchronous cross-module write needs its own ADR. `module-map.md` §3 records it.
- **Last-owner protection:** removing or demoting the last active owner of a company is refused.
- Memberships are administered afterwards only through `identity` use cases guarded by `manage:memberships:company`, and every change writes an `AuditLog` row.

## 6. Public routes

Controller guard scanning cannot see routes mounted by Better Auth's handler, so they are listed here and in `apps/api/src/auth/public-routes.ts`. CI fails if a route is neither guarded nor in this list.

| Route                                                            | Why public                                                                                                                                                       |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/auth/sign-in/email`                                    | login                                                                                                                                                            |
| `POST /v1/auth/sign-out`                                         | logout (own session only)                                                                                                                                        |
| `GET  /v1/auth/get-session`                                      | session probe                                                                                                                                                    |
| `POST /v1/auth/two-factor/verify-totp`                           | second factor                                                                                                                                                    |
| `POST /v1/auth/forget-password` · `POST /v1/auth/reset-password` | recovery                                                                                                                                                         |
| `GET  /v1/auth/verify-email`                                     | email verification                                                                                                                                               |
| `POST /v1/devices/register` · `POST /v1/devices/claim`           | device pairing with a single-use code valid 10 minutes, then a one-time token claim after a manager approves (T9b-2)                                             |
| `GET /v1/webhooks/whatsapp`                                      | ADR-0013 constant-time verify-token handshake; 10/IP/minute; no tenant                                                                                           |
| `POST /v1/webhooks/whatsapp`                                     | ADR-0013 raw-body Meta signature, configured WABA/sender; 120/IP/minute plus 600/verified-sender/minute; bounded concurrency; synchronous STOP commit; no tenant |
| `POST /v1/webhooks/*` (other providers)                          | signature-verified, tenant resolved from the payload (`CLAUDE.md` §6)                                                                                            |
| `GET  /health` · `GET /ready`                                    | probes                                                                                                                                                           |

Every public route is rate-limited in Redis **except `/health`**, which must report process liveness even when Redis is down or the limit is exhausted - otherwise an orchestrator restarts a healthy API during a Redis incident. `/ready` still reports Redis. Sign-up is **not** public: companies are created by `onboard-company`; users by the operator script `platform:create-user` in Phase 0. Inviting users into a company is a later deliverable (issue #19) — delivered by spec 076 (staff access and member invitations, `docs/adr/00NN-staff-access-and-invitations.md`).

> **Addendum, spec 076 (ADR-0063, provisional number).** Issue #19 is delivered by spec 076: staff
> access of employees through the new `manage:staff-access:branch` permission (owner, branch manager,
> evaluated on the employee's primary branch inside the write transaction), and member invitations
> through `manage:memberships:company` decided for the canonical owner inside the write transaction.
> Memberships are still administered through identity functions only, and every change still writes an
> audit row; the bounded staff→identity write exception is recorded in ADR-0063 decision 4 and in
> `docs/module-map.md` §3.1/§6.

## 6a. Revisions

**2026-11-27, spec 060 row 62b-1 / `AL-Q6` — the bounded team-contact read (`AL-Q6` / `PP-18.26`; `docs/specs/060-ratings-and-staff-app/owner-questions.ar.md` §26 & §62b — Status: Confirmed by Waleed 2026-11-27 17:05 Kuwait in the manager thread, «YES , YES , YES», `PP-280`; earlier delegated manager decision of 2026-11-27 05:33 Kuwait preserved as history):** the team-alert channels of row 62b (email and WhatsApp) need the recipient's own email address and phone number, and those live in the closed identity part of §2.1 that no runtime role may read. This addendum records the bounded way to read them: the SQL definer itself landed with the expand-only migration of `62b-1`, so **this addendum adds no migration and no grant**.

**The role.** Provisioned in `bootstrapRoles` before migrations run (like `pospay_approval_reader` in migration `0242` and `pospay_coverage_issuer` in migration `0250`), a new function-owner role `pospay_team_contact_reader` is created `NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOINHERIT`, `NOCREATEDB`, `NOCREATEROLE`, `NOREPLICATION`, a member of no role and with no members. It owns exactly one object and no table: the function `public.team_alert_recipient_contacts(p_company_id uuid, p_user_ids uuid[], p_at timestamptz, p_require_verified_email boolean DEFAULT true) RETURNS TABLE (user_id uuid, email text, phone_number text)`, declared `LANGUAGE plpgsql STABLE SECURITY DEFINER NOT LEAKPROOF`, with `SET search_path = pg_catalog, pg_temp` and `SET row_security = on`. Every object reference inside the body is schema-qualified (`public.`, `pg_catalog.`), and the parameters use the `p_` prefix to avoid column-name collisions in PL/pgSQL.

**The grants — column level only.** There is **no whole-table `SELECT` on `public."user"`**, and no role gets one:

- `GRANT USAGE ON SCHEMA public TO pospay_team_contact_reader`, with `REVOKE CREATE ON SCHEMA public FROM pospay_team_contact_reader`;
- `GRANT EXECUTE ON FUNCTION public.app_company_id() TO pospay_team_contact_reader`;
- `GRANT SELECT (id, email, email_verified, phone_number, phone_binding_approved_at, staff_access_company_id) ON public."user" TO pospay_team_contact_reader`;
- `GRANT SELECT (company_id, user_id, starts_at, ends_at) ON public.memberships TO pospay_team_contact_reader`, read through the role-scoped RLS policy `memberships_team_contact_select FOR SELECT TO pospay_team_contact_reader USING (company_id = public.app_company_id())`.

**No `BYPASSRLS`.** No runtime role has `BYPASSRLS`: `pospay_team_contact_reader` and `pospay_app` are both `NOBYPASSRLS`, and `pospay_app` gains **zero** direct privilege on `public."user"` — the definer is the only path to a contact.

**`withTenant` only.** `EXECUTE` on `public.team_alert_recipient_contacts` is granted **only** to `pospay_app`; it is revoked from `PUBLIC`, `pospay_auth`, `pospay_dispatcher`, `pospay_notifications` and every other role. The function therefore runs on the caller's existing `withTenant` transaction, and it enforces these exact rules:

- `p_company_id IS NULL OR public.app_company_id() IS NULL OR p_company_id IS DISTINCT FROM public.app_company_id()` raises `22023` (`invalid_parameter_value`);
- `p_at IS NULL` raises `22023` (`invalid_parameter_value`);
- `p_user_ids IS NULL OR pg_catalog.cardinality(p_user_ids) > 100` raises `22023` (`invalid_parameter_value`); an empty array (`cardinality = 0`) returns zero rows;
- `p_require_verified_email IS NULL` raises `22023` (`invalid_parameter_value`): the fourth parameter is the `GR-003(d)` switch below and has no unknown state;
- **One row per user (`EXISTS`, never `JOIN`) & active-membership window:** queries `public."user" u` where `u.id = ANY(p_user_ids)` and `EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = p_company_id AND m.user_id = u.id AND m.starts_at <= p_at AND (m.ends_at IS NULL OR (m.ends_at > p_at AND m.ends_at > pg_catalog.transaction_timestamp())))`, ordered by `u.id`. Using `EXISTS` guarantees at most one row per user even when a user holds multiple memberships across scopes, and requiring `m.ends_at > pg_catalog.transaction_timestamp()` prevents a historic `p_at` from returning contacts of a member whose membership has already ended;
- `email` is projected **only** when `u.staff_access_company_id IS NULL` and `pg_catalog.lower(pg_catalog.split_part(u.email, '@', 2)) <> 'staff.pospay.invalid'` (otherwise `NULL`). **`GR-003(d)` (Status: Confirmed by Waleed 2026-11-27 17:05 Kuwait in the manager thread, «YES , YES , YES», `PP-280`; earlier delegated manager proposal of 2026-11-27 05:33 Kuwait preserved as history):** whether invited members with an active membership whose `u.email_verified = false` receive operational emails is the fourth parameter `p_require_verified_email boolean DEFAULT true` of the function (`true` projects the email only when `u.email_verified = true`; `false` also projects it for an unverified invitee), passed by the callers from the single constant `TEAM_ALERT_REQUIRE_VERIFIED_EMAIL` in `packages/domain` (`true` — verified emails only, confirmed by Waleed), and tested for both values in `packages/db/src/__tests__/team-alert-recipient-contacts.spec.ts`. The switch is therefore not locked into the migration: flipping it needs one constant, no migration;
- `phone_number` is projected **only** when `u.phone_number IS NOT NULL AND u.phone_binding_approved_at IS NOT NULL` (otherwise `NULL`);
- users with neither a deliverable `email` nor an approved `phone_number` (both projected columns `NULL`), as well as foreign or inactive users, are filtered out and yield no row.

**Privacy and logging (`CLAUDE.md` §8).** A full phone number and an email address are never written to any log, error string, audit entry, or `NotificationDelivered` / `NotificationFailed` result event. The diagnostics of this read carry only `phone_last3` (and the hashed identities where they apply), exactly like the attempt ledger of ADR-0018 §3.

**2026-11-26, spec 079 PR-b - password recovery by email OTP (migration 0267; amends §2.1 and §3, ADR-0019 addendum 2026-11-26):** the global identity tables `auth_otp_challenges` and `auth_notification_attempts` keep their classification (§2.1: no `company_id`, no tenant RLS, owned by `pospay_owner`, reached only from `packages/auth` on `pospay_auth`) and gain two new uses. **Constraints widened, expand-only:** `auth_otp_challenges_context` also accepts exactly `{"purpose":"PASSWORD_RESET"}` and the `STAFF_PIN_RESET` shape (`companyId`, `businessId`, `branchId`, `deviceId`, `channel` `EMAIL` or `WHATSAPP`); `auth_otp_challenges_expiry` is 600 seconds for those two purposes and stays 300 seconds for the staff purposes; `auth_notification_attempts_template` allows `channel='EMAIL'` with `template_key` `password_reset_otp` or `staff_pin_reset_otp`, `template_revision=1`, `locale` `ar` or `en`, and no `provider_template_name`, beside the existing `WHATSAPP` rows (`staff_otp`, `staff_pin_reset_otp`); `auth_notification_attempts_deadline` is 600 seconds for the reset templates and 300 seconds for `staff_otp`. **Grants:** the exact column-level grants of the 2026-10-02 entry below are unchanged (no new column, no new `UPDATE`, still no `TRUNCATE`, `REFERENCES` or `TRIGGER`); `pospay_auth` gains exactly one new privilege, `EXECUTE ON FUNCTION public.platform_email_is_suppressed(bytea)`, symmetric to the WhatsApp grant, and still no privilege on `platform_email_suppressions`, `platform_email_feedback_inbox` or `platform_email_audit`; `pospay_app`, `pospay_dispatcher` and `pospay_notifications` are unchanged. `assertOtpInventory` and `assertEmailInventory` check both facts at start-up. **Behaviour that stays outside the database:** a `PASSWORD_RESET` proof never creates a session; on success it writes the credential `account` password hash, deletes every `session` row and every `reset-password:%` `verification` row of the user inside one transaction under the recipient lock and the challenge and user row locks, and leaves `two_factor` untouched, so the next sign-in still asks for the TOTP code; a user with `staff_access_operation_id` set or a synthetic staff email can never reach it (`076` D8). The worker reads the destination from `user.email` (already readable by `pospay_auth`) and sends only if its hash equals the challenge `recipient_hash`; the code and the address are never stored.

**2026-11-21, spec 074 step 0b - `user.nav_style` account preference addendum (shipped by 074-12; PP-214, NAV-Q6, NAV-Q10, NAV-Q16):** classification under `CLAUDE.md` §5 for the user's personal admin navigation style choice (`'A'`, `'B'`, or `'C'`). **Shipped:** an expand-only migration adds one nullable column `nav_style text NULL` to the global identity table `user` (§2.1), with the named check constraint `user_nav_style` restricting non-null values to `'A'`, `'B'`, or `'C'` (`NULL` means unset / default style C), no backfill, and no new index. It lands as two migration files, two journal entries (numbers 0258 and 0259): the first adds the column and the check `NOT VALID`, the second runs `VALIDATE CONSTRAINT`, so the validating scan never extends an exclusive lock. Because the preference is personal to the user across companies, `user` remains a global identity table with no `company_id` and no tenant RLS; the column is read and written **only** through `packages/auth` on the `pospay_auth` role, and no other package, module, or `pospay_app` connection may access `user`. **No new database grant or role change is added:** the existing table-level `GRANT SELECT, INSERT, UPDATE, DELETE ON "user" … TO pospay_auth` in `packages/db/migrations/0008_2026-09-23_identity-auth-grants.sql` already covers the column, and no runtime role gains `BYPASSRLS`. Shipped step 12 routes `GET /v1/me/preferences` and `PUT /v1/me/preferences` on `MeController` use `@Authenticated()` with `principal.userId` required (no session or staff-purpose session refused with `UNAUTHENTICATED` 401; a device token without `userId` refused with `FORBIDDEN` 403); `GET` reads via an `identity` `queries/` file calling the `packages/auth` reader (`CLAUDE.md` §6), and `PUT` is a `PERSONAL` write touching only the caller's own row and declared in `AUTHENTICATED_WRITES` (PP-7.1). As recorded in `CLAUDE.md` §8 (NAV-Q16), updating this cosmetic display preference writes no `AuditLog` row. verifies existing sign-in and operator user creation continue working alongside the nullable column outside Better Auth's core fields (`PREF-08`, following the `phone_binding_approved_at` precedent).

**2026-10-25, PP-58.3 (Waleed, technical):** one staging-only operator exception to §5's "memberships are
administered only through `identity` use cases". The M-1c check (b), a staff PIN sign-in on a paired counter device,
needs a staff user with an approved phone binding, and staff OTP is postponed (PP-58.1), so no product flow can create
one. `apps/api/scripts/staging-staff-user.ts` runs once in the staging `api` image (`docker compose … run --rm --no-deps
api`) and refuses unless all hold: `--target staging`, `DEPLOY_ENV=staging` (a literal set only by
`deploy/docker-compose.staging-shared.yml`), a `BETTER_AUTH_URL` host under `.staging.pospay.systems`, `COOKIE_DOMAIN`
`.staging.pospay.systems`, the same database for `DATABASE_URL` and `AUTH_DATABASE_URL`, and the two phone
acknowledgements in env. It creates the user through `createPlatformUser` (audited `user.created`) under a deterministic
`@staging.pospay.invalid` email, binds the phone only through `approvePhoneBinding`, and refuses when the email's user
and the phone's owner differ. The two tenant writes, a `staff` branch membership and an optional employee link, run as
`pospay_app` under `withTenant` and write an `AuditLog` row with a NULL actor and the operator named in `after`; they
live in the `@pospay/db/operator/staging-staff` subpath, the identity read in `@pospay/auth/operator/staging-staff`,
neither on the package's main entry. ESLint refuses both subpaths everywhere except two files: that script, and
`packages/auth/src/operator/staging-staff-identity.ts`, which wraps the identity read through the `@pospay/db` operator subpath; its override in
`packages/auth/eslint.config.js` lifts the operator ban for that one file only, and that file is reviewed to import
nothing else of either subpath. No grant, role
or RLS policy changes. The PIN is then set by the existing guarded `POST /v1/staff-pins/reset`. The script prints fixed
step lines and the user id, never the phone or the email. The supported way to run it is that compose run in the
staging image; the `staging:staff-user` package script reads a local `.env` and still has to pass the same guard.
One phone maps to one test user (the email is derived from the phone alone), so a wrong scope id refuses the run
without blocking the phone for the corrected rerun.

**2026-10-21, spec 058 TD-13 (first used by PR #468):** a route may be guarded by `@RequireAny([permission, …], target)`. The
caller passes when at least one listed permission is held at the target with no covering DENY on **that** permission; a
DENY on one listed permission does not refuse access through another. Every listed permission has the same scope, so the
target is validated once when the module loads and a list of mixed scopes fails there. `@Require(p)` is the one-element
case and writes the same `REQUIRE_ACCESS` metadata (`permissions`), so route coverage and the startup checks are
unchanged. In 42-4a (2026-11-04, issue #506), `companiesOf` completes under `withUser` before entering the company.
The target, all grants and the requested feature share one `withTenant(companyId, ..., { userId })` through `accessAt`;
`accessAtBranches` likewise reads all requested branches and their grants in one transaction. No transactions overlap
or nest. `readAccessTransaction` retains its active-company, canonical-owner and grant policies, and membership
targets retain descendant DENY checks. The evaluator still checks each listed permission separately. The guard stores
the server-read feature result only for that request, bound to the verified company and exact flag; `FeatureGuard`
consumes it, falling back to its existing reader when missing or mismatched. Permission refusal remains `FORBIDDEN`
before an authorized disabled feature returns `FEATURE_DISABLED`. Non-permission routes retain their fallback, and
no transaction remains open during controller execution. The public `RequestAuthorizer` contract is unchanged.
The use case supplies a pure permission callback over the target/grant data, evaluated inside that transaction
before any feature SQL; no raw transaction reaches the use case. A denied request therefore stays `FORBIDDEN`
even when the feature query would fail. For a permitted request, feature database errors propagate normally and
roll back the transaction; they are never converted to `FEATURE_DISABLED` or caught to continue an aborted transaction
(PR #835 review correction, 2026-11-05).
First use: `GET` staff columns accepts
`read:settings:business` or `manage:staff-app-columns:business` (MY-Q10, PP-27.1). PR #468 first built the pair with `manage:settings:business`; issue #496 replaced the second code with the new staff-app-columns permission (MY-Q5, Abu Salem; migration 0168), so a holder of `manage:settings:business` alone is now refused.

**2026-11-12, spec 072 `32b-cat-2` (SI-Q14 to SI-Q17):** a route may be guarded by `@RequireAll([permission, ...], target)`. `RequiredAccess` gains `mode: 'any' | 'all'`; `@Require` and `@RequireAny` write `'any'` explicitly, so every existing route keeps its meaning, and `@RequireAll` writes `'all'` under the same `REQUIRE_ACCESS` key, so route coverage and the startup checks count it unchanged. Every listed permission has the same scope, so the target is validated once when the module loads, exactly as for `@RequireAny`. `AccessGuard` forwards the mode to `AuthorizeRequest`, whose pure permission callback then requires **every** listed permission to be held at the target with no DENY covering **that** permission, where `'any'` requires one. The grants are still read once, in the one `accessAt` transaction of flow A, so no second transaction opens and the connection budget of CLAUDE.md §6 is unchanged. First use: closing and reopening a single service need `close:services:business` and `read:services:business`; closing and reopening a category need `manage:service-categories:business` and `read:service-categories:business`, because the confirmation reads the revision and the count that the write must echo. A holder of only one of the pair gets the uniform `FORBIDDEN`. The use case reads no membership and `catalog` gains no import arrow.

**2026-10-20, PP-7.1:** flow A may run as one transaction — membership proof in user context, then the company GUC is set in the same transaction only after the proof; a failed membership proof never sets `app.company_id` (it stays `''`).

**2026-10-19, PP-7.1/PP-7.2:** every `@Authenticated()` write is declared in `apps/api/src/modules/identity/http/authenticated-writes.ts` with its kind (`RECORD_SCOPED`, `PERSONAL`, or `DEVICE_ONLY`) and the symbol that performs the check. A write is any method other than GET, HEAD, OPTIONS or SEARCH, including a missing method. `createApp` refuses to start when a mounted write is missing from that list, or when two mounted controllers share a name and either has such a write. A spec keeps the list equal to the mounted writes and checks each symbol is declared in its file. Banning `@Authenticated()` on writes was rejected: a record-scoped or personal decision cannot be expressed as one static permission.

**2026-10-09, ADR-0038 (Accepted):** §3 bootstrap-owner exception amended — migration data steps read only `companies.id` as the owner; tenant effects run under `withTenant` on `pospay_app`.

**2026-10-02, PR 6 / ADR-0019:** the two OTP tables are global identity, owned by pospay_owner. pospay_auth has SELECT, column INSERT, DELETE for bounded 30-day retention and only challenge UPDATE(status,failed_attempts,code_mac,consumed_at,finished_at,updated_at) and attempt UPDATE(status,authorized_at,execution_id,sending_at,finished_at,failure_code,outcome_known,provider_message_digest,updated_at). No other runtime/PUBLIC grants, TRUNCATE, REFERENCES, TRIGGER, CREATE, membership or BYPASSRLS. Auth additionally receives only EXECUTE on platform_whatsapp_is_suppressed(bytea), never a global messaging table grant. This supersedes the pre-PR-6 auth function denial in §§2.5/3.

Session server-only purpose=STAFF_POS, immutable device context/authenticated time and eight-hour absolute deadline are global credential restrictions, never membership authority. Both Device and isolated host-only staff cookie are required on explicitly permitted staff routes; ordinary authenticated/admin/platform/Better Auth routes reject this purpose, including normal-cookie token substitution. Device-only OTP request/verify are explicitly guarded, not public routes. Auth owns derivation, MAC, consumption, Better Auth issuance/rotation and narrow worker execution/retention facades. The device-proven eligibility reader uses only withTenant of the authenticated device company as pospay_app; candidate lookup never permits withUser or auth tenant access. User-session membership discovery stays unchanged.

**2026-09-22, after Codex review of PR #5:** §4 split into three resolution paths (device tokens and API keys cannot go through `withUser()`); §2.2 and §2.3 policies split by command, so a tenant cannot delete or re-home a global role; every policy reads context through the `NULLIF` helpers, and both wrappers always set both settings.

**2026-09-23, after Codex round 2:** role references use a non-null `owner_key` (§2.3) so global roles can be assigned safely; device operators are authorized through employee memberships (§4 path B); `pospay_app` gets DML on `roles` / `role_permissions`; `apikey.company_id` stated as the one column on a global table; `/health` exempt from rate limiting.

**2026-09-23, after Codex round 3:** `role_permissions` cannot extend a global role; the tenant root `companies` is keyed on `id` alone; `withNewTenant` defines the onboarding bootstrap.

**2026-09-23, after Codex round 4:** `platform_grants` + `@RequirePlatform` authorize onboarding before any membership exists; `Principal.grants` carries every credential's permissions so the guard has one code path.

**2026-09-23, after Codex round 5:** grants keep their `effect` and are evaluated at the target scope (branch-level DENY under a business-level ALLOW); ALLOW overrides included; cache invalidation covers role and platform-grant changes; `platform_audit_log` for non-tenant audit.

**2026-09-23, after the plan v4 debate:** bootstrap-owner exception; `pospay_dispatcher` role for the outbox dispatcher; `onboard-company` idempotency coordinated by the unique key with no persisted `IN_FLIGHT` state.

**2026-09-23, T7b:** the dispatcher's delivery metadata gains `next_attempt_at` (backoff and claim lease) and `parked_at` (retry then park, per-aggregate ordering — Waleed); consumers dedupe on `consumed_events (company_id, consumer_id, event_id)` as `pospay_app`; the 24 h idempotency sweep is `sweep_expired_idempotency_keys(batch_size)`, `SECURITY DEFINER` with a pinned `search_path`, executable by `pospay_dispatcher` only — it deletes expired keys and nothing else.

**2026-09-23, after Codex round 6:** `withNewTenant` is context-only and the idempotency claim precedes the company insert; the synchronous `identity → tenancy` write is recorded as the one exception to `module-map.md` §3; offline money-moving actions without an operator credential are quarantined until P2-T9.

**2026-09-23, T9a-2:** `roles` is keyed on `(id, owner_key)` — that pair is what the FKs reference, and no unique on
`id` alone reveals another tenant's role. Membership and override scopes are `scope_type` + `scope_id` with generated
`scope_business_id` / `scope_branch_id` columns, so a scope naming another company's business or branch fails a
tenant-qualified FK. `permission_overrides` reach the user branch through their membership. The requested company comes
from the `x-company-id` header or the session hint and is refused before any `withTenant` unless an active membership
covers it. The Redis permission cache is deferred to the first membership-changing use case (T9a-4).

**2026-09-23, T9a-3:** `platform_grants.granted_by` / `revoked_by` name the operator (text) — the first grant exists
before any user holds a platform permission. Revocation keeps the row. `platform_audit_log` rows: `user.created`,
`grant.granted`, `grant.revoked`. The set-password link reuses Better Auth's reset verification row and is printed once
to the operator.

**PP-285.2(b) — personal sign-in proof from a paired reception device.**
Owner card PP-285.2(b)-1 confirmed reception approval. Independent security review closed without
blockers. Abu Salem's decision is pending.
The short-lived QR nonce and phone attempt are authentication proofs. If a new durable credential
record is required, classify it as global auth-only storage, not a tenant business table. Owning
tenant and pairing identifiers are immutable proof bindings, never grants. Use a dedicated,
purpose-separated auth adapter with a least-privilege auth role and explicit bounded retention.
Store only proof digests and the minimum immutable context needed for verification, with
terminal secrets removed. The kiosk rechecks its own pairing through the existing device
boundary. The phone gets no tenant access from scanning. Once an authorized operator has
approved a specific attempt and the phone proves possession of its attempt key, the server may
resolve the employee and read her PIN hash through a narrowly declared pre-auth exception
using `pospay_app` with `withTenant` for only the server-bound company, business and branch.
Keep the hash in the verification boundary. The implementation plan must explicitly amend
CLAUDE.md §5 for this new entry point before code. No auth role tenant access,
`withUser` before proof, runtime DDL privilege, or new `BYPASSRLS` grant is authorized.
Classify the per-session method as a global, server-only credential restriction like the
existing personal purpose. The proof does not satisfy another route's credential requirements.
The implementation proposal must identify exact tables, atomicity, grants and test the denied
role and cross-tenant paths before review. See [ADR-0019](0019-staff-otp-login.md) and
[ADR-0027](0027-personal-staff-session.md). This entry does not authorize a migration.

## 7. Consequences

- **`CLAUDE.md` §5 is amended** in the same PR: the "no fourth way to reach the DB" sentence names the auth path as the one exception, reachable only from `packages/auth` on `pospay_auth`.
- T4 creates the three roles and all three wrappers; T5's isolation suite runs as `pospay_app` and additionally asserts `pospay_auth` cannot read any tenant table.
- T9a adds tests that `pospay_auth` sees no tenant table, `pospay_app` cannot read `account` or `two_factor`, a user lists only their own memberships under `withUser()`, and an owner lists their company's memberships under `withTenant()` but not another company's.
- Adding a Better Auth plugin later requires classifying its tables here first.
- Cost: two DB pools instead of one, and a per-request membership read (cached in Redis, invalidated on change).

## 8. Alternatives rejected

| Alternative                                 | Why not                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| `BYPASSRLS` on the auth role                | one leaked query path reads every tenant — the exact risk RLS exists to remove |
| `company_id` on `user` / `session`          | a user belongs to several companies; the column would lie                      |
| Better Auth `organization` as the authority | two authorities for permissions (§5.1); its model has no BUSINESS/BRANCH scope |
| Auth in a separate database                 | cross-database consistency for `onboard-company` with no gain at this size     |
| Per-MAU hosted auth (Clerk, Auth0)          | rejected earlier on cost (~500k MAU at 50 KWD/shop)                            |
