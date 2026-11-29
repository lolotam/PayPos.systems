# ADR-0027 — Personal phone staff sessions and enrollment

- Status: Accepted
- Date: 2026-10-04
- Sources: Owner decision 2026-10-04; ADR-0013 §§6–9; ADR-0019 Q4

## Addendum — reception QR and PIN on a personal phone (PP-285.2(b))

**Status:** Owner confirmed reception approval in PP-285.2(b)-1. Independent security review
closed without blockers. Abu Salem's decision is pending. The attendance card and
existing personal OTP flow keep their current contracts.

**Decision.** Use the [reception proof ceremony](0019-staff-otp-login.md#addendum--reception-qr-and-pin-for-personal-sign-in-pp-2852b)
to sign in to «شغلي» with the employee's own permanent PIN. This amends the 2026-10-21
addendum's “needs no PIN step” only for this new sign-in method. Personal OTP still has no
PIN step, and neither method opens a reception private-view window. The authenticated principal is
the employee's verified global user. The source device, tenant, business, branch and immutable
authentication method are set by the server from the ceremony. Verify the approved user,
active employee and covering membership in the candidate tenant at issuance and on own-scope
requests. The originating branch must still grant current authority. The four own reads cover
services performed, commissions, attendance history and ratings, subject to their existing
permission, feature and history rules. The branch proving authority does not remove otherwise
eligible historical records in the same business. No other employee's records, other-workspace
access or operational write is granted by this method.

Issue the existing isolated `STAFF_PERSONAL` cookie with a server-only QR/PIN authentication
method and an absolute eight-hour deadline starting at successful durable session issuance.
Neither the approval time nor a standalone PIN comparison starts the session. No sliding
renewal, extension by scanning, or inheritance of the reception operator's deadline. Replace
earlier personal sessions only after the new session is durable, using existing per-user
serialization. Logout, stop-access, phone change and eligibility revocation apply as today.
QR/PIN credentials do not authorize ordinary admin, kiosk, device or platform routes. They
confer no enrollment or attendance authority.

**Enrollment.** Deny first enrollment, registration options and finish, replacement and rebinding
under this method, including when there is no existing binding. Registration options and verify
currently require a live personal session issued by personal OTP. When WhatsApp OTP delivery is
closed, this design adds no enrollment bootstrap for a new employee. She can read «شغلي» and use
her attendance card at reception. Phone attendance still requires the existing attendance flow
and a valid binding and assertion under [ADR-0039](0039-passkey-installation-lock.md). A QR/PIN
session alone cannot call attendance challenge or assertion routes, even for an employee with
a binding. A QR/PIN session must carry its method marker. Enrollment must positively require
the OTP method after rollout. Before opening QR/PIN issuance, let the pre-marker eight-hour
sessions expire under existing rules while newly issued OTP sessions carry their marker.
Any later permission to enroll directly from
this flow needs a separate owner-approved authorization decision.

## Context

ADR-0019 STAFF_POS proves an operator at a paired kiosk. Enrolling its authenticator
would bind a shared device. Employees need a restricted session on their own phones.

## Decision

Use Better Auth issuance with server-only `purpose=STAFF_PERSONAL`, immutable workspace
context, original authenticated time and absolute deadline. `pospay-personal.session_token`
is separate from admin and kiosk cookies: host-only, Path=/v1, HttpOnly, Secure,
SameSite=Lax. Exact configured POS origins are required; production trusts only
`https://pos.pospay.systems`, staging only `https://pos.staging.pospay.systems`, local
only explicit localhost origins. Never infer trust from headers or cookie-sharing domains.

An employer-supplied company/business hint restricts OTP request context. Before OTP
proof identity may read only a boolean eligibility result inside that candidate tenant:
approved global user must link to one active employee in that business and have an
active covering membership. Never use withUser before proof, return employee/account
information or add tenant grants to auth. After verification the same reader supplies
the employee id server-side and rechecks eligibility on every request. Deleted company or employee, relinking, expired membership or changed approved phone refuse access.

Dated employee attachments use each branch's effective timezone and the injected Clock,
with inclusive `from` and exclusive `to`; an unknown local date grants no attachment.
The shared reader applies this rule before/after OTP proof, on personal-session and
own-scope guards, and in the locked enrollment recheck. Staff reads effective timezones
through tenancy's existing `describeWorkspaces` surface in the same tenant transaction.

Personal purpose allows only enrollment/status/session/logout and explicitly enabled
own-scope capabilities (schedule/leave, attendance challenge/assertion, and the four
staff-app reads in the 2026-11-05 addendum below). It has
no POS/device, role/business/admin/platform grants. Generic Better Auth routes refuse it,
including a copied token under the normal cookie. Device credentials cannot upgrade it.
Kiosk sessions cannot enroll; no session substitutes for a fresh attendance UV assertion.

Reuse the ADR-0019 global ledger and independent derivation/MAC keys with a separately
domain-tagged personal context, shared phone/IP Redis counters, newest challenge wins,
300-second OTP, five failed attempts, 60-second cooldown, 5/20 requests per hour and
25/100 verifications per hour. STOP and disabled-by-default delivery apply unchanged.
Workers receive the same id-only ledger transport, not a second messaging pipeline.

Replacement serializes by verified global user; create and validate the new durable
session before invalidating earlier personal sessions for that user.
Logout/replacement clears personal forms/caches across tabs. Pairing/admin state survives.
No phone, code, challenge, credential material or assertion is persisted in the PWA.

Owner decision 2026-10-04 (recommended option): personal sessions have an eight-hour
absolute lifetime, without sliding renewal or idle timeout, matching the ADR-0019
kiosk deadline. This is a fixed auth policy with no environment setting. Existing OTP
delivery gates keep personal issuance closed while delivery is disabled; ordinary
API/worker readiness is independent of those optional capabilities.

## Enrollment and later attendance

Auth uses the exact ADR-0013 pins and plugin adapter, enforcing verified registration UV
in its hook; plugin generic HTTP routes stay inaccessible. Credentials use the global
auth-only `passkey` table; staff owns tenant binding history, revision, audit and outbox.
Serialize first binding against the employee row and its partial unique active index.
Unbound credentials remain inert after race/failure. Existing binding refuses replacement.
Registration exclusions contain only credentials backing active employee bindings. The root
injects a staff-owned binding reader into auth; identity enumerates only the verified user's
membership companies with `withUser`, then staff reads each company's bindings with `withTenant`.
Auth maps opaque binding ids to credential descriptors on its auth-only adapter. Missing or
failed binding reads refuse options rather than use the plugin's full credential list.
Orphans are retained and omitted from exclusions: retry uses a fresh ceremony and credential,
never implicitly activates an orphan. No best-effort deletion is added because global registration
and tenant binding have separate commits; deletion could race another company's active binding.

Attendance facade stores a fresh 120-second challenge in global verification storage,
with immutable user/company/employee/binding id/revision/branch/operation/QR context.
Atomic consumption and serialized credential counter update precede an internal
one-operation proof. PR 22 locks/rechecks binding and revision, membership, QR and
presence inside the attendance transaction. No generic passkey login is introduced.

## Consequences

Application roots inject auth capabilities into staff-owned ports; staff does not import
auth. Identity owns session routing; staff owns employee eligibility and enrollment through
the exported identity membership reader.
No business cross-module write arrow or auth tenant-table privilege is added.
Unknown or partial configuration closes only personal/OTP capability. Live delivery is
not enabled by this ADR. Manager unbind and clocking remain separate slices.

The separate POS entry is `/personal?company=<company-id>&business=<business-id>`.
Those identifiers are routing hints, never eligibility. A manager supplies the workspace link;
the UI does not ask staff to type identifiers. Missing/invalid hints show a request-link instruction.
Session replacement invalidates earlier personal sessions for the same verified global user, and
client tabs clear private caches on replacement, logout, failed session probes and offline transitions.

## Addendum 2026-10-21 — own reads on the reception device (spec 060 D-A13, docs PR 57-0)

Waleed answered MY-Q1 on 2026-10-21 (PP-18.1, against the recommended option): «شغلي» and «حضوري» open on the
personal phone **and** on the shared reception device after the employee's PIN. This ADR's personal purpose is
unchanged: it keeps its 8-hour absolute session, needs no PIN step and gets no private-view window, because the
phone is the employee's own. On the reception device the same reads go through the ADR-0019 `STAFF_POS` operator
session instead, behind the private-view window recorded in ADR-0019's addendum of the same date: a fresh PIN proof
at most 60 seconds old, at most 5 minutes from the opening, a server-enforced 60-second idle expiry, and clearing on
leave, sign-out and replacement.

The same routes serve both paths through `STAFF_ROUTE = 'staff'` plus `PERSONAL_ROUTE = 'staff'`, as the ADR-0026
leave routes do (spec 060 FR-A06b). A personal request never receives `PRIVATE_VIEW_EXPIRED`. Both paths send `no-store`
responses and persist no private data in the PWA, and the cache clearing above applies to both. The one stored item
is the reception device's window metadata (ADR-0019 addendum, item 7): the `window_id`, its `session_ref` and `window_seq`, and two expiry instants, with
no personal data, removed when the window closes. The personal path stores nothing. Adding the four own reads to
this ADR's list of personal-purpose capabilities is recorded in the 2026-11-05 addendum below (spec 060 D-A5).

## Addendum 2026-11-05 — staff-app own reads (spec 060 D-A4/D-A5, 57-1a)

The personal purpose explicitly permits four own reads: `read:service-sessions:own`
(orders), `read:commissions:own` (commissions), `read:attendance:own` (staff) and
`read:ratings:own` (customers). This closes the 57-1 capability-list deferral above;
it does not enable an endpoint before its own API slice lands.

All 13 human system roles receive these defaults, as for own leave. Device roles
cannot hold them, including historical role grants and personal ALLOW overrides,
which the existing eligibility projection suppresses without deleting history.
An own code grants neither staff login nor access to another employee. The existing
ownership evaluator requires verified actor and subject user identities to match
before evaluating scoped grants. Covering DENY wins for non-owners; the canonical
company owner's immunity follows ADR-0026 and never bypasses ownership, employee
eligibility, workspace or feature checks. A custom role named owner has no immunity.

Each consuming read resolves its employee from the session's user and immutable
company/business context inside its existing tenant transaction. It rechecks the
active employee, current user link, employment dates, dated branch attachment,
covering live membership, own permission and feature using one sampled Clock.
Client employee ids never select the subject. A selected branch must belong to the
session business and the employee's active attachment; it cannot be replaced by
another allowed branch to bypass a refusal. The branch proving current authority
does not itself restrict the employee's historical records in the same business.
No nested transaction or grants on the personal principal are introduced.

FR-A01…FR-A04 use `@Authenticated()`, `STAFF_ROUTE = 'staff'`,
`PERSONAL_ROUTE = 'staff'` and `@PrivateViewRoute()`: Authorization selects the
staff/operator path and otherwise the personal path, with no admin fallback.
The delivered 57-1b/57-1c window policy is unchanged: personal reads need no window,
dead staff sessions answer 401 before the window check, and a missing or expired
window answers 403 `PRIVATE_VIEW_EXPIRED`. Own leave stays outside the window policy.
Responses are `no-store`; no private data is persisted or synced by the client.

## Addendum 2026-10-22 — own web-push subscription (spec 063, ADR-0052, sub-PR 28b-1)

The personal purpose gains one more own-scope capability: the employee registers, refreshes and revokes **her own**
web-push subscription for the company of her session (`GET /v1/staff/push/config`, `PUT /v1/staff/push/subscription`,
`POST /v1/staff/push/subscription/revoke`). The company and the user come from the session, never from the body; a
`STAFF_POS` reception session, an admin session, a device key and a platform principal are refused. The two writes are
declared in `AUTHENTICATED_WRITES` as `PERSONAL` with this guard as their check.

The server keeps the subscription's endpoint and keys under RLS and scrubs them on revocation, and keeps only a
company-scoped hash of the installation id (ADR-0029). The statement above that the personal path stores nothing stays true
of private data. The one thing the PWA keeps from sub-PR 28b-4 is a single non-private local record in its own IndexedDB
database (`pospay-push`): a random delivery token, the person's `subscriber_ref` (a SHA-256 of a fixed tag and the global
user id, the same in every company), the company id it was enabled for, the public VAPID key id and a `suspended` flag. It
holds no phone, code, challenge, credential, name or notice text, is outside the private-cache clearing described above,
and is deleted on an explicit sign-out and when notifications are switched off. A session that is merely replaced or
expired does not delete it (ADR-0052 §7). Sub-PR 28b-4 also keeps one `localStorage` flag,
`pospay.push.invitationSeen` = `'1'`, so the one-time invitation to turn notifications on (spec 063 WP-Q1) is shown only
once on a phone. It names nobody and holds nothing private, and it is never cleared, so a declined invitation stays
declined on that phone.

## Addendum 2026-10-23 — explicit sign-out and the back-office signal (spec 067, issue #554 items 2 and 4)

- **Status:** Item 1 Accepted with sub-PR 067-1 (2026-10-24). Item 2 stays Proposed and becomes Accepted when
  sub-PR 067-2 merges (SO-Q1: Waleed picked option 2 on 2026-10-24; Abu Salem's pick is pending and binds if it
  differs).

1. **Logout without a live session.** `POST /v1/staff/personal-session/sign-out` no longer runs the personal session
   guard. A session-optional sign-out policy checks the exact configured POS origin, refuses an `Authorization` header
   (403, as device credentials still cannot stand in for this purpose) and applies a per-IP rate limit. Possession of
   the server-signed `pospay-personal.session_token` cookie is the authority to end that session; eligibility and the
   phone binding are not consulted. It answers 200 `SIGNED_OUT` when it ended a live `STAFF_PERSONAL` session and 200
   `NO_SESSION` otherwise, and never 401; it sends the clearing `Set-Cookie` only when the request carried the
   personal cookie (spec 067 D-6). The client-side clearing rules above
   (private forms and caches on logout; the push record on an explicit sign-out) are unchanged.
2. **One own-scope display flag.** The personal session read (`GET /v1/staff/personal-session`) and the personal
   sign-in answer carry `back_office: boolean`: whether the signed-in user counts, under the owner's answer to SO-Q1,
   as someone the back office is for in the session's business. It is computed on the server on each read, after proof,
   only from the user's own memberships active now whose scope covers the session's business (the whole company, that
   business, or one of its branches); a membership in another business of the same company never counts (spec 067
   FR-010, BR-003). It is a display hint only: the personal purpose gains
   no capability, no guard or query may read it to allow an action, and it reveals nothing about anyone else. This
   ADR's rule against returning account information applies to the pre-proof eligibility read and is unchanged.
