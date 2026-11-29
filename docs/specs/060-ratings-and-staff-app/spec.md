# Spec 060 — The staff app "my" pages, customer ratings and the alert rules (Phase 1 rows 57, 57b, 57c, 58–62)

> **Status:** Draft · 2026-10-21 · docs-only PR. **PP-18 batch 1 answered (Waleed, 2026-10-21):** RT-Q1 postponed the whole rating track to the end of the
> project, **but Abu Salem's pick (2026-10-22) replaced it and the track resumes** (below); RT-Q2…RT-Q10 and RT-Q12 are decided for the track (RT-Q6 and RT-Q10 against the recommended
> options, both since replaced by Abu Salem); RT-Q11 (where the public page is hosted) is answered: a small copy of `apps/menu` that holds only the rating page, on its own address (Waleed, card through his super agent, 2026-10-22, batch 46; Abu Salem picked the same, 2026-10-23).
> PP-18 batch 4: MY-Q1…MY-Q4 answered (MY-Q1 and MY-Q2 against the recommended options). Batch 5: MY-Q5, MY-Q7, MY-Q8
> and RT-Q13 (PP-20.4) answered (MY-Q5, MY-Q7 and RT-Q13 against the recommended options).
> PP-18's last batch (2026-10-21): AL-Q1…AL-Q6 and the RT-Q7 follow-up answered (AL-Q1, AL-Q2 and the follow-up against
> the recommended options); MY-Q9 answered as PP-21.1 (against the recommended option).
> **Abu Salem's binding picks (decisions page, batch 40, 2026-10-22; CLAUDE.md §1 5b), replacing Waleed's where they differ:** **RT-Q1** the link is computed from
> the request's id with a secret key held only in Dokploy, in memory at send time, with a versioned key, and a new ADR records it; **Waleed's clarification
> (chat, 2026-10-22): «نرجّعها دلوقتي (أبو سالم)»: the rating-messages track is no longer postponed, Abu Salem's option for the link applies and rows 58–61 return to the plan.**
> **MY-Q2** the staff app shows the current month and the one before (with **MY-Q9**: the admin setting stays, default two months, range 1–12; built by issue #497, with the database `CHECK` narrowed later by issue #519). **MY-Q5** a new permission «أعمدة تطبيق الموظفين»
> for the owner, the general manager and the business manager, grantable (`manage:staff-app-columns:business`, built by issue #496, migration 0168; the existing `manage:settings:business` is no longer used for it). **MY-Q7** a corrected attendance session shows the new time and the «اتعدّل»
> mark only, no reason and no editor. **RT-Q6a** the average is of the current month, with the number of ratings beside it. **RT-Q7** a new permission «قراءة التقييمات» for the owner, the general manager, the business manager and the
> branch manager, each in their scope, grantable only to a membership whose role is one of those four (the grant use case refuses it otherwise, 61-1b); **RT-Q7b** comments show only to the owner and those three managers, which is every possible holder, so a "holder without comments" never arises.
> **RT-Q10** no, not in this phase: a customer who opted out stays opted out (sub-PR 58-3 is not built). **AL-Q1** a new permission «إدارة التنبيهات» for the owner, the general manager and the business manager, grantable (`manage:alert-rules:business`, built
> by issue #495, migration 0167). **RT-Q13** its own permission «إدارة رسايل التقييم» (`manage:rating-requests:business`), the owner only at first, grantable.
> **AL-Q8** (the bell wording of the attendance-exception and document-expiry notices; batch 52, PP-36.1) is answered by Waleed and Abu Salem (2026-10-23): the detailed wording, against the recommendation: the document bell gives the exact expiry date and the document number (stored by the new sub-PR 62-2e), the attendance-exception bell content and whether the number is optional were asked as two follow-ups (issue #537: the chosen option names only the expiry date and the document number); AL-Q8b is decided (Waleed and Abu Salem, 2026-10-23, the recommended option: employee, branch and the exact time of the open clock-in); AL-Q8c is decided (Waleed and Abu Salem, 2026-10-23, the recommended option: the document number is optional) (owner-questions §29 and §30), see §3. CS-Q30 (spec 059, batch 48) is answered: the employee sees full correction details, never the customer's name (MY-06). **RT-Q11** (where the public rating page is hosted) is answered: a separate rating-only copy of `apps/menu` (60-2 waits for its ADR, §11). **RT-Q14** (issue #452) is answered: a visit recorded live up to 30 minutes after the close is rated (Waleed, card through his super agent, 2026-10-22, batch 46; Abu Salem picked the same, 2026-10-23). MY-Q10's guard is settled. **MY-Q6** (what an employee sees of her approved earnings; a money question) was answered the same way by Waleed and Abu Salem on the decisions page
> (batch 37, 2026-10-22; the recommended option): an approved month shows «معتمد» and the approved amount, and a correction shows in the month it landed in under «تصحيح»; its detail was replaced by **CS-Q30** (Waleed's card, 2026-10-22): full details as the manager sees them, never the customer's name.
> AL-Q7 (PP-29.1), AL-Q8 and its follow-ups AL-Q8b and AL-Q8c (#537) are answered, see §3; no answer is PENDING. A rule that waits on something else is marked here and
> blocks only the sub-PRs named in §3. **No code starts before this spec is merged.**
> **Two parts:** **Part A** — the staff app (rows 57, 57b, 57c). **Part B** — ratings and alerts (rows 58, 59, 59b, 60,
> 61, 62). Each part has its own decisions, tests, requirements and sub-PR plan; §1–§3 and §8–§9 are shared.
> **Governed by:** [SPEC §2–§4, §10–§12](../phase-1/SPEC.md), PRD D-30, D-38, D-39, D-41, D-43, D-46, D-47, D-52,
> D-57, D-58, [ADR-0010](../../adr/0010-phase-1-ports-and-events.md), [ADR-0011](../../adr/0011-public-rating-link.md)
> (with `CLAUDE.md` §5, the fourth session-less entry point), [ADR-0013](../../adr/0013-passkey-and-platform-suppression.md),
> [ADR-0018](../../adr/0018-notification-delivery.md), [ADR-0026](../../adr/0026-employee-own-leave-access.md),
> [ADR-0027](../../adr/0027-personal-staff-session.md), [ADR-0037](../../adr/0037-not-clocked-in-alert-discovery-and-recipients.md).
> **Relates to:** [spec 050](../050-orders-record-service-session/spec.md) (sessions, `business_date`, SS-Q12, the
> recording events rows 50/59 consume), [spec 055](../055-orders-change-line-performers/spec.md) (a performer change
> before the claim changes who is rated; after it, nothing — SPEC §10), [spec 033](../033-staff-document-expiry-job/spec.md)
> (row 62's one-time recipient attachment contract), [spec 036](../036-staff-not-clocked-in-alert/spec.md) and
> [spec 039](../039-permissions-documents-owner-default/spec.md) (interim rules and recipients row 62 replaces).
> **Depends on:** rows 17, 22 (merged), 34 (merged), 35 (merged), 4/4b/5 (merged), G3 (ADR-0011, accepted); **row 50**
> (commission projection and estimate on read) for the estimate only; rows 15, 28 (merged) for row 62.
> **Consumed later by:** row 28b (staff web push needs the staff app shell of 57b), row 28c (its lead time lives in
> row 62), row 56b (statement reminders read row 62's rules). **Any alert emitter merged after 62-1 (rows 52/53, 56b included)
> takes recipients from `AlertRulesPort` in its own slice; one merged before is moved by sub-PR 62-2c.**

## 1. What and why

The salon owner's pains are attendance and commissions (SPEC §1). This spec gives each employee one place on her own
phone to see what she did and what she is likely to earn, and gives the owner a customer's voice after each visit
without letting that voice touch commission (D-41, D-14).

**Worked example (salon «صالون الأميرة», branch السالمية, `Asia/Kuwait`, opening hours 10:00–22:00).**

- **Staff app.** سارة (hair) opens PosPay on her own phone, signs in with the WhatsApp code (ADR-0027) and sees «شغلي»:
  this month's lines she performed — date, time, service, the customer's first name «نورة», her share and the estimated
  commission, as the manager ليلى allowed in the staff-columns setting (D-47). The phone of نورة never appears (D-43).
  She also sees «حضوري» (her clock-ins this month, a «متأخرة 12 دقيقة» note on Monday, a «اتعدّل» mark on a day the
  manager corrected) and «إجازاتي» (request, cancel, and the status of her leave requests — the API already exists,
  ADR-0026).
- **Ratings.** نورة had a صبغة at 15:10 with سارة and رنا (70/30). At 16:10 (`due_at` = 15:10 + 1 h, before the 22:00
  close) the job claims her request, reads her active lines through `DaySessionsPort`, snapshots سارة and رنا, and sends
  one WhatsApp message with a link. نورة opens it: the page shows only «صالون الأميرة» and five stars (ADR-0011 §4). She
  gives 2 stars and writes «الصبغة طلعت غامقة». Both سارة and رنا get the 2 stars in their average (SPEC §10); ليلى
  gets a low-rating bell (≤ 2 stars, D-41); the comment is visible only to the owner and the three managers holding the ratings-read permission in their scope
  (ليلى, the owner; reception never sees comments, RT-Q7b); the staff app (سارة, رنا) and the public page never show it
  (FR-B15). Their commission does not move (D-14).
- **Alert rules.** The owner opens «التنبيهات»: one row per alert kind with on/off, recipients, channels and the delay
  or lead time, plus one master switch (D-47). Turning «تقييم منخفض» off stops the bell to ليلى from the next rating on.

## 2. Already decided — cited, not re-asked

| Ref | Rule | Source |
|---|---|---|
| S-1 | Low rating = **≤ 2 stars**; it emits `LowRatingReceived` only if the alert is on | SPEC §10, D-41 |
| S-2 | One request per customer **per business** per day; the day and closing time come from the branch of her **last** session that day; `due_at = min(last session + 1 h, closing)`; each new session moves it; `send_deadline = closing + 30 min`; **no deadline when opening hours are unset**; past the deadline → `CANCELLED (PAST_DEADLINE)`, never the next day | SPEC §10, D-30, D-52, D-58 |
| S-3 | Transitions SCHEDULED → SENDING → SENT; SCHEDULED → CANCELLED; `NO_ACTIVE_LINE` reopens before the deadline; `PAST_DEADLINE`, `OPTED_OUT`, SENDING and SENT are terminal | SPEC §10 |
| S-4 | The claim is authoritative: `DaySessionsPort` read at claim time; attribution fixed at the claim; a cancel after the claim does not remove a performer; a session after it is not rated | SPEC §10, D-52 amended, ADR-0010 |
| S-5 | At most once end to end: `FOR UPDATE SKIP LOCKED` claim, attempt row committed before the provider call, a redelivery with an attempt row is not resent; a lost rating is acceptable, a duplicate is not; `notifications` refuses after `send_deadline` (attempt `EXPIRED`) | SPEC §10, ADR-0018 §1 |
| S-6 | Every performer in the snapshot gets the stars; her average is the mean of the ratings attributed to her; ratings never change commission | SPEC §10, D-41, D-14 |
| S-7 | Token `<company_id>.<256-bit random>`, only its SHA-256 stored, 7-day life from issuance, single use by an atomic `UPDATE … WHERE consumed_at IS NULL`, same token opts out until expiry (also after rating), per-IP limit **30 requests/IP/minute** shared by all rating operations, generic bilingual 429 with `Retry-After` | ADR-0011 §1–§4, §7 |
| S-8 | The page shows **only the business name and the stars form** (1–5 stars, optional comment, submit, opt-out); comment = optional plain text ≤ 1,000 characters, no links or images; `no-store`, `no-referrer`, no trackers, no indexing | ADR-0011 §4 |
| S-9 | **Comments never reach the staff app or a public response**; in the admin they are visible only to the owner and the general, business and branch managers holding the ratings-read permission in their scope (RT-Q7b, Abu Salem 2026-10-22: back to the owner/manager-only rule of ADR-0011 §4; Waleed's 2026-10-21 «أي حد معاه الصلاحية» amendment is replaced). Because the permission can only be held by those roles (RT-Q7), every holder sees comments. This owner decision **overrides the `rating_comments` staff column** that SPEC §4 still lists (see §9, amendment 1) | ADR-0011 §4, §7 (Waleed, 2026-10-02; Abu Salem, 2026-10-22; §8 is withdrawn) |
| S-10 | Page opt-out sets `customers.opted_out_at` at once and blocks every later claim; it is company-wide (one customer per company); a WhatsApp STOP is the separate global suppression; at most one request per business already claimed that day may still be delivered | SPEC §10, ADR-0011 §3, ADR-0013 |
| S-11 | The employee sees **her own** average; she sees her own commissions; reception is like any employee plus the entry screen | D-41, D-46, SPEC §11 V1–V2 |
| S-12 | Staff see the customer's **name only**; the phone is masked to the last 3 digits everywhere except the entry form and is never a staff column, an export or a log line | D-43, SPEC §4, SPEC §11 R1 |
| S-13 | The employee's normal view is **her own services only, with the allowed columns, without the customer's phone**; reading the whole branch's sessions is `read:service-sessions:branch` (four manager roles, grantable by the owner) | spec 050 SS-Q12 (Waleed, 2026-10-12) |
| S-14 | The manager picks which columns the staff app shows, **one setting per business**; the allowed codes are SPEC §4's list | D-47, SPEC §4 |
| S-15 | The estimate is computed on read (never stored); no plan → the estimate says «مفيش خطة» (never a silent zero); a whole-period plan version → the staff app says the calculation changed | SPEC §6, D-57, D-38 |
| S-16 | Every alert kind has on/off, recipients, channels (WhatsApp, email, in-app) and its delay or lead time, plus a **master switch**; every alert can be switched off alone and all at once | D-47, SPEC §12 |
| S-17 | Not-clocked-in: on, 20 min after shift start, the four scoped manager roles, in-app, **no email** | D-47, spec 036 NC-Q1, NC-Q2, NC-Q4, ADR-0037 §3 |
| S-18 | Document-expiry alerts go only to holders of `read:files:business`; row 62 attaches recipients **once** to notices emitted without them (the spec 033 contract) | spec 039 OD-Q3, spec 033 "PR 62 contract" |
| S-19 | Staff private access is online only: no private data persisted or synced in the PWA; caches cleared on logout/replacement | `CLAUDE.md` §7 (ADR-0019), ADR-0027 |
| S-20 | Leave: request, cancel and list own requests already exist (`staff/me/leave-requests`, kiosk and personal sessions); no leave balance in Phase 1 | ADR-0026 |

## 3. Owner questions and what each blocked

All are in [owner-questions.ar.md](owner-questions.ar.md) with options and a recommended option. MY-Q6 is a money
question (what staff earn, `CLAUDE.md` §1 5b) and went to Abu Salem too (both owners picked the same); the others went to Waleed. Since PP-23.2
(`CLAUDE.md` V3.14, 2026-10-21) every question is on the shared decisions page for both owners and Abu Salem's pick binds
on a difference: the product questions among PP-15…PP-23 were republished in batch 40 with Waleed's picks (here PP-18 = MY-Q1…MY-Q8,
RT-Q1…RT-Q10 and RT-Q12, AL-Q1…AL-Q6; PP-20.4 = RT-Q13; PP-21.1 = MY-Q9; RT-Q11 was asked in batch 46), and AL-Q7
is in batch 45. All are answered (RT-Q15, a closed weekday, row 59-1: both owners chose option 2 on 2026-10-25, batch 77): the last answered, AL-Q8c (batch 57, PP-41.2: the optional number), by Waleed and Abu Salem on 2026-10-23. The last answered: RT-Q11, RT-Q14 and CS-Q30 in spec 059 on 2026-10-22, AL-Q8 on 2026-10-23 (batch 52, PP-36.1), and AL-Q8b on 2026-10-23 (batch 57, PP-41.1; Waleed and Abu Salem). If Abu Salem picks differently, his pick replaces the answer and the rule it names.

| ID | Subject | Blocks |
|---|---|---|
| MY-Q1 | My pages on the personal phone only, or also on the reception device after PIN | **Answered (PP-18.1): both, the reception device after the PIN** — against the recommended option (D-A13, sub-PR 57-0) |
| MY-Q2 | How many months back the staff app shows | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.2 «add option to admin how many months can be shown»):** the current month and the one before; the per-business admin setting stays (MY-Q9: default two months, 1–12) (D-A14). Built by issue #497 (the database `CHECK` narrows later, issue #519) |
| MY-Q3 | Default columns when the manager has not chosen | **Answered (PP-18.3): her work and her money only** (D-A6) |
| MY-Q4 | May the column setting hide the estimate | **Answered (PP-18.4): yes, an ordinary column, shown by default** (MY-20) |
| MY-Q5 | Who edits the staff-columns setting | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.5 «نفس إدارة الإعدادات»):** a new permission «أعمدة تطبيق الموظفين» (proposed code `manage:staff-app-columns:business`) for the owner, the general manager and the business manager, grantable to anyone; it covers the columns and the months-back setting. Built by issue #496: the PUT guard, the GET `RequireAny`, the seeding migration 0168 and the tests use `manage:staff-app-columns:business`, and `manage:settings:business` alone is refused |
| MY-Q6 | What a closed (approved) month shows: the approved amount or the estimate | **Correction detail replaced by CS-Q30 (Waleed's card, 2026-10-22): full details, never the customer's name.** **Answered (batch 37, 2026-10-22; Waleed and Abu Salem picked the same option, the recommended one):** «الشهر المعتمد يبان عليه «معتمد» والمبلغ المعتمد، والتصحيح يبان في الشهر اللي نزل فيه بكلمة «تصحيح» من غير تفاصيل» (MY-06, FR-A02) |
| MY-Q7 | What the employee sees of a manager's attendance correction | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.7 «كل التفاصيل»):** the new time and the «اتعدّل» mark only, without the reason and without who edited (D-A10) |
| MY-Q8 | Cancelled lines in «شغلي»: shown with a mark, or hidden | **Answered (PP-18.8): shown struck through** (MY-07) |
| MY-Q9 | The months-back setting's default and allowed range (D-A14) | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-21.1 «شهر، ولحد 24»):** the default is two months (the current and the previous), and the manager picks from 1 to 12. Built by issue #497 (the database `CHECK` narrows later, issue #519) |
| MY-Q10 | Who opens the staff-columns settings screen (FR-A07) | **Answered (PP-27.1): «أي واحدة منهم تكفي (المقترح)»** — `read:settings:business` or `manage:settings:business`; 57c-1 builds the any-of guard (spec 058 TD-13). With MY-Q5 changed (Abu Salem), the guard accepts `read:settings:business` or the new staff-app-columns permission (#496) in place of `manage:settings:business` (orchestrator decision, 2026-10-22; built by #496: a holder of `manage:settings:business` alone gets 403 on the read too) |
| RT-Q1 | How the rating link reaches the sender without storing the token (ADR-0011 open question 1) | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.9 «نأجّل رسايل التقييم لنهاية المشروع»):** the link is computed from the request's id with a secret key held only in Dokploy, in memory at the moment of sending; the key has a version number so it can change later without breaking links already sent; a new ADR records it (D-B7, 59b-1). **Waleed (chat, 2026-10-22): «نرجّعها دلوقتي (أبو سالم)»: the rating track is no longer postponed and rows 58–61 return to the plan** |
| RT-Q2 | Approval of the ar/en copy: WhatsApp message, page, completion, opt-out, unavailable link | **Answered (PP-18.10): approved as proposed** (§B.4 copy); used when the track resumes |
| RT-Q3 | A per-business switch for sending rating requests, and its default | **Answered (PP-18.11): a switch, off at first** (D-B16); used when the track resumes |
| RT-Q4 | Which closing time counts when a day has two opening periods, and which day an overnight interval (its close and its post-midnight visits) belongs to (after-close behaviour is settled by S-2) | **Answered (PP-18.12): the last close of the day; an overnight interval belongs to the day it started** (D-B3); used when the track resumes |
| RT-Q5 | A visit recorded after its day ended (late entry): rated or not | **Answered (PP-18.13): no message**, with or without opening hours (RT-05); "after its day ended" means more than 30 minutes after the day end (RT-Q14) |
| RT-Q6 | The average's window and the minimum count before an employee sees it | **Window (RT-Q6a): answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.14 «آخر 90 يوم»): the current month, with the number of ratings beside it. Minimum count (RT-Q6b, PP-18.15): shown from the first rating** (Waleed; no difference recorded) (D-B12) |
| RT-Q7 | Who reads ratings, averages and comments in the admin | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.16 «نفس صلاحية جلسات الفرع»):** a new permission «قراءة التقييمات» (proposed code `read:ratings:branch`) for the owner, the general manager, the business manager and the branch manager, each in their scope, grantable only to a membership whose role is owner, general manager, business manager or branch manager (enforced in the permission grant use case, 61-1b). **Follow-up RT-Q7b: answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's «أي حد معاه الصلاحية»):** comments show only to the owner and the three managers. RT-Q7b was asked about holders of `read:service-sessions:branch`, which no longer gates ratings; with RT-Q7's grant rule every holder of `read:ratings:branch` is the owner or one of the three managers, so the "holder without comments" branch does not arise (FR-B15, BR-B4; ADR-0011 §8's amendment is withdrawn) |
| RT-Q8 | The low-rating alert before the alert-rules screen exists | **Answered (PP-18.17): on, in-app, the four managers in the visit branch's scope** (the recommended interim rule; RT-22) |
| RT-Q9 | What the low-rating alert shows | **Answered (PP-18.18): stars, branch, date, performers' names, the customer's name and the last 3 phone digits; the comment in-app only**, WhatsApp/email say «there is a low rating, open PosPay» (the recommended option; RT-23) |
| RT-Q10 | May reception or a manager undo a customer's opt-out | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.19 «الريسبشن والمدير»):** no, not in this phase; whoever opted out stays opted out. Sub-PR 58-3 and RT-17b are not built in this phase |
| RT-Q11 | Where the public rating page is hosted | **Answered (Waleed, card, 2026-10-22, batch 46):** «نعمل نسخة صغيرة من `apps/menu` فيها صفحة التقييم بس، على عنوان لوحده» — a separate rating-only deployable with its own address; it needs an ADR for the deploy target before 60-2 (§11). Abu Salem picked the same (2026-10-23) |
| RT-Q12 | The message names the performers (first names) when there are several | **Answered (PP-18.20): all first names; more than 3 → «the team of <business>»** (the recommended option; D-B6) |
| RT-Q13 | Who may switch rating requests on or off for a business (D-B16) | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-20.4 «نفس صلاحية التنبيهات»):** its own permission «إدارة رسايل التقييم» (`manage:rating-requests:business`), held by the owner only at first, grantable to anyone (59-2) |
| RT-Q14 | A visit recorded live after the close (22:15 at a 22:00 close): late entry (no message) or on time (rated), issue #452 | **Answered (Waleed, card, 2026-10-22, batch 46):** «تتحسب» — recorded up to 30 minutes after the day end, the visit belongs to the day and is rated; later it is a late entry. Abu Salem picked the same (2026-10-23) (RT-05, RT-06; 59-1) |
| RT-Q15 | A visit on a weekday that is missing from a branch's configured opening hours (a closed day): no rating request, or a request treated like "no opening hours" | **Answered (Waleed, card, 2026-10-25, batch 77, PP-66), against the recommended option:** treat it like a day with no hours: the request is due one hour after the visit, with no send deadline, and the day ends at the branch-local midnight. Abu Salem confirmed option 2 on the decisions page at 14:56 Kuwait (RT-05; 59-1) |
| AL-Q1 | Who edits the alert rules | **Answered by Abu Salem (batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's PP-18.21 «نفس إدارة الإعدادات»):** a new permission «إدارة التنبيهات» (proposed code `manage:alert-rules:business`) for the owner, the general manager and the business manager, grantable to anyone. Built by issue #495: the route guards, the access check, the seeding migration 0167 and the tests use it |
| AL-Q2 | Alert rules per business or per branch | **Answered (PP-18.22): «نشاط، والفرع يغيّر»**, business rules a branch may override (D-B13) — against the recommended option |
| AL-Q3 | Recipients chosen by role or by named person | **Answered (PP-18.23): by role** (recommended) |
| AL-Q4 | What the master switch covers | **Answered (PP-18.24): team alerts only** (recommended); rating requests keep their own switch (D-B16) |
| AL-Q5 | The default of every alert kind (the table in §B.4) | **Answered (PP-18.25): approved** (recommended) |
| AL-Q6 | Email/WhatsApp to team members: in row 62, or later after a contact-read ADR | **Answered (PP-18.26): later, in row 62b** (recommended); row 62 is in-app only |
| AL-Q7 | Who a «مدير الفرع» recipient means on alert kinds with no branch (document expiring, statements) | **Answered (PP-29.1, batch 45, the recommendation; Waleed and Abu Salem agree):** for `DOCUMENT_EXPIRING`, «مدير الفرع» means the managers of the employee's primary branch (`employees.primary_branch_id`), so an employee attached to two branches has one; recipients stay filtered to holders of `read:files:business` (OD-Q3, S-18, RT-28): the role picks candidates, the permission filters them. On the `STATEMENT_*` kinds «مدير الفرع» cannot be chosen. 62-1 (PR #467, built before the answer) accepts it; issue #486 owns both the validator that refuses it and the cleanup of any stored selector, and must land before 62-2c enables the emitter |
| AL-Q8 | What the bell says for an attendance exception and for an expiring document | **Answered (batch 52, PP-36.1, 2026-10-23; Waleed and Abu Salem picked the same, the second option, against the recommendation; owner-questions §28):** «نص مفصّل: يزوّد تاريخ الانتهاء بالظبط ورقم المستند.» The document bell carries the document type, the exact expiry date and the document number; the attendance-exception bell, which has no document, is decided by AL-Q8b (Waleed and Abu Salem, 2026-10-23, owner-questions §29: the employee, the branch and the exact date and time of the clock-in left open) (the recommendation was a short wording with the employee and branch only, the document by its type and the days left). Unblocks 62-2d. 62-2e makes the number optional per AL-Q8c (Waleed and Abu Salem, 2026-10-23, owner-questions §30). No document number is stored today, so the new sub-PR 62-2e adds it; the number never enters a log, an audit entry, an event, the outbox or `safe_parameters` (CLAUDE.md §8, 62-2d) |

---

# Part A — The staff app (rows 57, 57b, 57c)

## A.1 Scope and decisions record

**In:** «شغلي» (my lines and their estimate, row 57), «حضوري» and «إجازاتي» (row 57b), the staff-columns setting and its
admin screen (row 57c). All in `apps/pos` behind the ADR-0027 personal session, one screen per slice.

**Not in Part A:** push subscriptions and reminders (rows 28b/28c); the employee's IBAN (spec 040 IB-Q6: a later row of
its own); requesting an attendance correction from the app (row 26a is manager-initiated); a leave balance (ADR-0026);
the statement PDF or Excel (rows 56, 27g); anything about other employees.

| ID | Decision (technical; none is an owner question) | Alternative rejected |
|---|---|---|
| D-A1 | **Each module serves its own "my" read**: orders serves my lines (it owns lines, performers, customer id and already reads catalog, customers and settings by port, ADR-0041), commissions serves the estimate per line and in total, customers serves my rating average, staff serves my attendance. The POS screen calls them side by side and joins the estimate to a line by `line_id` for display only | one aggregating endpoint (it would need a module reading three others, an arrow nobody declared); commissions serving the whole line list (customer names and prices are not in its projection and must not be, SPEC §4 `CommissionLine`) |
| D-A2 | **Columns are enforced on the server.** Every "my" read loads the business's staff columns through `StaffColumnsPort` in its own transaction and omits a disallowed field from the response; the client only renders what it receives (`CLAUDE.md` §8: never only in the UI) | filtering in the POS (a hidden column would still travel to the phone) |
| D-A3 | `StaffColumnsPort` consumers: commissions, customers and staff (approved in ADR-0010 §2; staff reads `monthsBack` for «حضوري», D-A14) and **orders, which ADR-0010 does not list**: orders' port is a new port and needs an **ADR-0010 addendum before any code** (ADR-0010 requires an ADR before a new port), shipped as docs PR **A-0** (§A.5) together with worker orders' `AlertRulesPort` (D-B14). A-0 also adds the port rows to `module-map.md` §3, the three read-only `→ settings` arrows to §2 and the §6 `imports`, and regenerates the YAML; each adapter only adds its `reads` line in the sub-PR that writes it (ADR-0010 addendum §4) | a shared helper in `packages/` (settings data read outside the settings module) |
| D-A4 | **New own permission codes**, following ADR-0026 (an own code is refused unless the actor's user is the subject employee's user; owner immunity and covering DENY as ADR-0026): `read:service-sessions:own` (orders), `read:commissions:own` (commissions), `read:attendance:own` (staff), `read:ratings:own` (customers). Defaults: every human role, like `read:leave:own` (`role-defaults.ts`, `humans`), which is what D-46 and S-11 say; devices forbidden. A per-person DENY hides one employee's page | reusing branch read codes (they would show colleagues' rows, against S-13) |
| D-A5 | **ADR-0027 addendum** (sub-PR 57-1): ADR-0027 lists the personal purpose's own-scope capabilities as "schedule/leave; later attendance challenge/assertion". The four reads of D-A4 are added to that list explicitly, with the same live employee and membership recheck on every request | enabling them silently on `PERSONAL_ROUTE` |
| D-A6 | Storage of the column setting: a nullable `staff_columns text[]` on `business_settings` (one row per business, D-47), `NULL` = the MY-Q3 default (PP-18.3: `date, time, service, customer_name, share, estimated_commission, tip, rating_average`, without `list_price`, `discount` and `net`; `rating_average` stays hidden until the rating track ships, D-A7) (the `business_settings` "null = template" pattern), a `CHECK` that every element is an allowed code and there are no duplicates; every change audited (`CLAUDE.md` §8, settings) | a new table (one value per business does not need one) |
| D-A7 | **Allowed codes:** `date, time, service, customer_name, list_price, discount, net, share, estimated_commission, tip, rating_average`. `rating_comments` is **not** an allowed code (S-9). **`rating_average` stays hidden until sub-PR 61-3 ships (the rating track resumes, RT-Q1):** the code exists in the enum, but the column screen does not offer it, a saved set that names it is refused, and «شغلي» never returns it, until sub-PR 61-3 lifts all three. `customer_phone` never exists as a code (S-12). **Context fields outside the setting:** every row of «شغلي» always carries `line_id` and the branch name (the employee's own workplace, needed to tell two branches apart), and a cancelled line also carries `cancelled: true` and `cancelled_at` (MY-07, MY-Q8), whatever columns are hidden; every other field is one of the codes above | keeping `rating_comments` because SPEC §4 lists it (the later owner decision in ADR-0011 overrides it) |
| D-A8 | A line belongs to «شغلي» when the employee is a **current** performer of it (her `line_performers` row), in the line's business, in the month asked, by the session's `business_date`. Her **share** is her `share_bps` of the line; money fields are canonical KWD strings (spec 050) | listing every visit she touched (removed performers see nothing after a performer change, spec 055) |
| D-A9 | The month is a business-timezone calendar month (`YYYY-MM`), like statements (SPEC §5). Default = the current month at the injected Clock | a rolling 30 days (does not match the statement) |
| D-A10 | «حضوري» shows her attendance sessions by `working_date`: branch name, clock-in, clock-out, `late_minutes` (already stored on the session), source (QR / card), open exceptions by kind (no notes), and, for a session a manager corrected (spec 035), the corrected time and the «اتعدّل» mark only (MY-Q7, Abu Salem 2026-10-22, replacing Waleed's PP-18.7 «every detail»): never the time before, the written reason or the name of who made the edit. Lateness is shown, never deducted (SPEC §7) | recomputing lateness on the phone |
| D-A11 | «إجازاتي» uses the existing ADR-0026 routes unchanged; Part A adds only the POS screens and their tests. **Amended by issue #885 (2026-11-20):** the own list `GET /v1/staff/me/leave-requests` is ordered newest first (MY-16b); its parameters, cursor shape and response are unchanged. **Amended by issue #890 (2026-11-20):** the two own write routes answer with the written request plus a live server-decided `can_cancel` (MY-16c); the admin routes and the own list are unchanged | a second leave API |
| D-A13 | **«شغلي» and «حضوري» also open on the shared reception device (MY-Q1, PP-18.1)**, through the ADR-0019 `STAFF_POS` operator session after her PIN, besides the ADR-0027 personal session. Because that device is shared and its session is 8 hours with no idle timeout, these private screens get their own short window: opening one asks for the PIN again (a fresh PIN proof, at most 60 s old), the server grants a **private-view window of at most 5 minutes** bound to that session and operator, and every «شغلي» or «حضوري» read (FR-A01…FR-A04) on `STAFF_POS` is refused without a live window (route policy FR-A06b). **The 60 s idle limit is enforced by the server, not by the tab:** the auth-owned window record holds `opened_at` and `last_activity_at`; every «شغلي» or «حضوري» request on `STAFF_POS` passes only when `now − last_activity_at ≤ 60 s` and `now − opened_at ≤ 5 min`, and a passing request sets `last_activity_at = now` (each request extends the window by 60 s from its own time, never past 5 minutes from the opening); a request after 60 s without one is refused with 403 `PRIVATE_VIEW_EXPIRED` and the window is closed (the operator stays signed in and the screen returns to the PIN step; a dead operator session is still 401 `UNAUTHENTICATED`, ADR-0019 addendum 2026-10-21), so a killed tab, a lost connection or a bypassed client never keeps it open. While the screen has input it sends a throttled activity touch (at most one every 20 s) on the same route policy, so the server clock follows real use. Leaving the screen, sign-out or operator replacement also close it and clear the screen and the query cache in every tab (ADR-0019's replacement clearing). Responses are `no-store` and nothing is persisted (S-19). The window is a new rule for ADR-0019 (which has no idle timeout) and ADR-0027 (which lists own reads for the personal purpose only), so **sub-PR 57-0 adds the ADR-0019/0027 addendum before any code**. «إجازاتي» is not affected: its ADR-0026 kiosk and personal routes (D-A11) need no window and keep their behaviour | personal phone only (the recommended option, not chosen); the 8-hour operator session with no extra step (any colleague at the counter would see her commission) |
| D-A14 | **How many months back (MY-Q2 and MY-Q9, Abu Salem 2026-10-22, replacing Waleed's PP-18.2 and PP-21.1 «شهر، ولحد 24»):** a per-business admin setting `staff_months_back smallint NULL` on `business_settings`, with `CHECK (staff_months_back BETWEEN 1 AND 12)` and a `NULL` default that means 2, the current month and the one before. The merged 57c-1 stored `CHECK (… BETWEEN 1 AND 24)` and read `NULL` as 1. Issue #497 changes the rule in the domain and the contract (default 2, range 1–12, 422 `STAFF_MONTHS_BACK_INVALID`) and, as the expand step (CLAUDE.md §10), leaves the database `CHECK` at `BETWEEN 1 AND 24`, because migrations run before the new containers start and the still-running old API accepts 13–24. Until the contract step, **a stored value of 13–24 is read as 12** (`effectiveStaffMonthsBack` clamps on read, so the GET and every `StaffColumnsPort` reader return 12; a test stores 24 and asserts 12). The contract step is issue #519, after this release is deployed: the ADR-0038 data step `staff-months-back` (reads only `companies.id` as the migration owner, then clamps each company's rows to 12 under `withTenant` on `pospay_app`, no new grant, no `BYPASSRLS`), then the `CHECK` swapped to `BETWEEN 1 AND 12` as `NOT VALID` and validated in a second migration. It counts calendar months in the business timezone (D-A9), the current month included; the «شغلي» and «حضوري» reads (FR-A01…FR-A04) and MY-13 use it, and «إجازاتي» (D-A11) is not limited by it; `StaffColumnsPort` returns it with the column set. It sits on the column-settings screen under the staff-app-columns permission (MY-Q5, Abu Salem; issue #496); changes are audited `settings.staff_months_back_changed` | a fixed window (an admin option was asked for, and Abu Salem kept it with a default of two months) |
| D-A12 | Plan order: **57c-1 (the column setting's storage and port) comes before 57-2**, because every "my" read needs `StaffColumnsPort`. IMPLEMENTATION-PLAN splits row 57c accordingly: 57c-1 does not depend on row 57, and the rest of 57c (the admin screen, 57c-2) still does | building 57-2 on a hard-coded column list and changing it later |

## A.2 User scenarios and acceptance criteria

Named tests; integration tests against real Postgres (T2 stack) unless marked unit or UI. سارة and رنا are employees,
منى the receptionist (cashier), ليلى the branch manager, the salon's owner «المالك».

### Story A1 — سارة sees her own lines and estimate (P1)

- **MY-01** سارة signed in with a personal session asks for this month: she gets exactly the lines whose current
  performers include her, newest first, with only the allowed columns. رنا's lines that سارة did not perform never
  appear; a line shared by both appears for both, each with her own share.
- **MY-02** A field outside the allowed columns is **absent** from the response (not `null`), for every code of D-A7;
  the D-A7 context fields (`line_id`, branch name, and `cancelled` / `cancelled_at` on a cancelled line) are always present.
  A UI test asserts the hidden column is not on the screen (`CLAUDE.md` §9).
- **MY-03** No response, log line or error of these routes contains a customer phone, a colleague's id or name, or a
  comment (S-9, S-12). A contract test checks the response schema has no such field.
- **MY-04** `customer_name` shows the customer's name only; a customer with an opt-out still appears (opt-out concerns
  ratings, spec 050).
- **MY-05** (row 50, blocked) With `estimated_commission` allowed, the estimate card shows the total of the current
  DRAFT month for her and the estimate per line; with it hidden the response carries **no figure at all** (neither
  total nor per line) and the card is not shown; it equals the engine on the DRAFT projection (SPEC §6). `NO_PLAN` / `NO_SALARY` show
  «مفيش خطة عمولة لسه» and no number (D-57). A whole-period version shows «الحساب اتغيّر» (D-38).
- **MY-06** MY-Q6 (both owners, 2026-10-22): a month whose statement is approved shows «معتمد» and the approved amount, the same figure that will be paid, never the estimate; a correction posted into a later month shows in that month under «تصحيح» with its full details as the manager sees them (date, service, original month, was, became, difference) and never the customer's name (CS-Q30, Waleed's card 2026-10-22, PP-32.1, replacing MY-Q6's «without details»; Abu Salem's pick replaces it if it differs); a month still DRAFT keeps showing the estimate (MY-05).
- **MY-07** MY-Q8 (PP-18.8): a cancelled line is shown struck through with «اتلغت» and its cancellation date, and no
  commission.
- **MY-08** Tips: with `tip` allowed, her own tips of the month by method (cash / card) from her own tip rows; never a
  colleague's tip.

### Story A2 — Access (P1)

- **MY-09** No personal session, an expired session (8-hour absolute life), a reception-device (`STAFF_POS`) session without a live private-view window (D-A13), a
  device, an admin cookie, or a session of another business → 401/403, nothing returned.
- **MY-10** The employee was deleted, unlinked from the user, or her membership expired after sign-in → 403 at the
  recheck of that request (ADR-0027).
- **MY-11** A per-person DENY of `read:service-sessions:own` (or `read:commissions:own`) hides that page for that
  employee only; the owner's immunity follows ADR-0026.
- **MY-12** A request naming another employee, a branch she is not attached to, or a foreign business → uniform 403;
  no client field selects the employee (the server takes it from the session).
- **MY-13** A month before the business's `staff_months_back` window (D-A14) → 422 `MY_PERIOD_OUT_OF_RANGE`; a
  malformed month → 400. Unset (`NULL`): the current month and the previous one pass and the month before them → 422 (MY-Q2,
  MY-Q9, Abu Salem). Saving 3 lets the previous two months through and refuses the fourth; saving 12 lets 11 previous
  months through; 0 and 13 → 422 (and the `CHECK` refuses them in the database); «إجازاتي» lists are not limited.
- **MY-13b** Reception device (D-A13): سارة on the shared device enters her PIN → «شغلي» shows her lines; after 60 s idle
  the screen returns to the PIN step and the query cache is empty; a request after the 5-minute window → 403
  `PRIVATE_VIEW_EXPIRED`, nothing returned, سارة still the signed-in operator and the PIN step shown; after منى
  replaces her as operator → 401 `UNAUTHENTICATED` and nothing returned; a stale PIN proof (over 60 s) does not open a
  window. **Killed tab:** the tab is closed without sending the close request → a request 61 s after the last one → 403
  `PRIVATE_VIEW_EXPIRED` and the window is closed on the server; requests every 50 s keep it open, and the first one
  past 5 minutes from the opening → 403 `PRIVATE_VIEW_EXPIRED`. The window_id, cross-tab, sleep, clock-rollback and
  late-request cases are listed in the ADR-0019 addendum of 2026-10-21 (item 8).
  The same
  for «حضوري»: after her PIN it shows her sessions, after 60 s idle the screen returns to the PIN step with an empty
  cache, and `GET /v1/staff/me/attendance` outside a live window → 403 `PRIVATE_VIEW_EXPIRED` with the operator still signed in. «إجازاتي» on the same device opens with no PIN
  step, as today (D-A11).

### Story A3 — My attendance and my leave (P1)

- **MY-14** «حضوري» lists her sessions of the month by `working_date` with D-A10's fields; an open session shows
  «لسه ما بصمتيش خروج»; a `MISSED_OUT` session shows «خروج ناقص»; a voided session (row 26c) is not shown.
- **MY-15** MY-Q7 (Abu Salem 2026-10-22): a corrected session shows the corrected time and «اتعدّل» and nothing else of the
  correction: the response carries no time before, no reason and no editor (a test asserts the keys are absent); an
  uncorrected session shows no mark.
- **MY-16** «إجازاتي» requests, cancels a pending request and lists her requests through the ADR-0026 routes; errors
  are the existing named errors; a UI test asserts the visible status of each request.
- **MY-16b** (issue #885) Her list is newest first: `GET /v1/staff/me/leave-requests` orders by the request id
  descending (a UUID v7, so it follows creation time: exactly inside one API process, to clock precision across
  processes; unique, so it needs no second key), `next_cursor` stays the bare id of
  the page's last item and the next page holds older requests (`id < cursor`). A request made while she pages
  appears only on a fresh first page; no row is skipped or repeated, and a decision or cancellation keeps the
  row's place. The admin employee list, its `open=true` filter and the manager inbox keep their ascending id order
  (spec 068 TD-2). The only consumer is the POS «إجازاتي» screen, which treats the cursor as opaque, so an older
  bundle keeps working; a cursor held across the deploy (or across a rollback) is read in the other direction, so
  that one «Next page» repeats rows already on screen and ends the paging until the screen's 15-second re-read
  from the first page corrects it; no row is lost. No new index: `leave_requests_company_employee_id_idx` is read
  backwards. Tests: pagination over several pages, a request inserted mid-pagination, the EXPLAIN assertion, and a
  UI test of the visible order across two pages.
- **MY-16c** (issue #890) The «آخر طلب» card can cancel the request it shows, only when the server allows it.
  `POST /v1/staff/me/leave-requests` and `POST /v1/staff/me/leave-requests/{leaveId}/cancel` answer with
  `OwnLeaveWriteResult`: the written request plus `can_cancel`. The flag is never stored in the idempotent
  response: after the write commits, a separate bounded read (one row by id, the caller's own employee) re-checks
  her authority live through the same access check and the same `can_cancel` expression the list rows use, so the
  card and the history row always agree, and an idempotent replay answers with the authority of the moment. When
  that read cannot confirm authority (access refused, feature off, row out of scope, or the read fails) the write
  still succeeds and the flag is `false`. The card shows «إلغاء الطلب» only on `can_cancel === true`, sends its
  `id` and `revision`, is disabled while the request runs, and after any confirmed cancel of the same request
  (from the card or from its history row) shows the confirmed «ملغاة» result with no button, even when the history
  refresh then fails. Refusals keep the existing handling (401/403/404 clear private data; 409 keeps the history).
  The admin routes keep `LeaveRequest`. #890 assumed an oldest-first history; after #885 the card still matters
  whenever the new request is not on a loaded page. No migration. Tests: allowed, refused and replay HTTP cases,
  the bounded read's shape and EXPLAIN, and UI tests of the visible button state.

### Story A4 — The staff-columns setting (P1/P2)

- **MY-17** With nothing saved, every read uses the MY-Q3 default (D-A6): no `list_price`, `discount` or `net`; `rating_average`
  not returned until sub-PR 61-3 ships.
- **MY-18** A holder of the staff-app-columns permission (MY-Q5, Abu Salem) saves a column set; the next read of every employee of that business
  follows it; one audit entry `settings.staff_columns_changed` with before/after codes.
- **MY-19** An unknown code, a duplicate, `rating_comments` or `customer_phone` → 422 `STAFF_COLUMNS_INVALID`;
  nothing saved.
- **MY-20** MY-Q4 (PP-18.4): `estimated_commission` is an ordinary toggle, shown by default; saving a set without it hides
  the estimate card (57-5).
- **MY-21** A caller without the permission (a holder of `manage:settings:business` alone included, MY-Q5), a device, or another business → uniform 403.

### Edge cases

- An employee attached to two branches sees her lines of both, each with its branch; the setting is per business.
- An employee in two businesses of the same company sees only the business of her session (ADR-0027 workspace).
- A line recorded late (D-49) appears under its own `business_date`, with the «متأخرة» mark.
- A performer change (spec 055) that removes سارة removes the line from her list from that revision on.
- Offline: the screen shows «محتاج إنترنت» and keeps nothing (S-19).

## A.3 Requirements

- **FR-A01** `GET /v1/staff/me/service-lines?month=YYYY-MM&cursor&limit` (orders, `queries/`): her current-performer
  lines of the month in the session's business, projected by `StaffColumnsPort` (D-A2), cursor-paginated, newest first.
  Guarded by `@Authenticated()` + `PERSONAL_ROUTE` + an explicit own check of `read:service-sessions:own` (ADR-0026),
  feature `orders`.
- **FR-A02** (blocked on row 50) `GET /v1/staff/me/commission-estimate?month=YYYY-MM` (commissions, `queries/`):
  `{ status: 'ESTIMATE' | 'NO_PLAN' | 'NO_SALARY' | 'APPROVED' (MY-Q6: the statement is approved; `total` is the approved amount, and corrections posted into the month show under «تصحيح» with the manager's detail fields (date, service, original month, was, became, difference) and never the customer's name, CS-Q30; the exact fields are fixed in 57-3), total?, per_line?: [{ line_id, amount }], corrections?: [{ kind (LINE | SALE | TIP_CARD | TIP_CASH), source_period, business_date | null, service_name_ar | null, service_name_en | null, previous_amount, new_amount, amount }] (in every month with corrections, DRAFT or APPROVED; the service fields only on a `LINE` correction, as spec 059 FR-033 freezes a sale or tip correction without line detail; CS-Q30: the manager's detail fields, never a customer field),
  recalculated?: boolean }`, computed on read by the engine (S-15); `total` **and** `per_line` only with
  `estimated_commission` allowed, otherwise `{ status: 'HIDDEN' }` with no amount (D-A2); `read:commissions:own`, feature `commissions`.
- **FR-A03** `GET /v1/staff/me/tips?month=YYYY-MM` (orders): her tips of the month by method, only with `tip` allowed,
  under `read:service-sessions:own`.
- **FR-A04** `GET /v1/staff/me/attendance?month=YYYY-MM` (staff, `queries/`): D-A10's fields; `read:attendance:own`,
  feature `staff`.
- **FR-A05** (ships with 61-2; the rating track resumes, RT-Q1) `GET /v1/staff/me/rating-summary` (customers, Part B FR-B14): the own-scope authorization (live employee, active membership, the `customers` feature and `read:ratings:own`) runs **before** the `rating_average` staff column toggle, so a disabled column answers the authorized caller `200 { visibility: 'HIDDEN' }` without querying any rating row.
- **FR-A06** Every FR-A route resolves the employee from the session server-side (ADR-0027), samples the Clock once,
  rechecks the employee, membership and own permission inside the read transaction, and returns `no-store`.
- **FR-A06b** Route policy of FR-A01…FR-A04 (D-A13): today `PERSONAL_ROUTE = true` makes `SessionGuard` call
  `personalSessionRequest` at once (`apps/api/src/shared/session.guard.ts`), so a `STAFF_POS` session would be refused
  before any window check. These routes use the combined `PERSONAL_ROUTE = 'staff'` policy the ADR-0026 leave routes
  already use (Authorization supplied → the `STAFF_POS` operator path, otherwise the personal session; never an admin
  fallback), plus one more check on the `STAFF_POS` path: a live private-view window for that session and operator
  (within 60 s of its last request and 5 minutes of its opening; a passing check extends it, D-A13), otherwise 403 `PRIVATE_VIEW_EXPIRED`: the operator stays signed in and the POS returns to the PIN step. A dead operator session is still 401 `UNAUTHENTICATED`, because the session checks run first. Each route carries both `STAFF_ROUTE = 'staff'` and `PERSONAL_ROUTE = 'staff'`, as the leave routes do. The `SessionGuard` change is named in the 57-0 addendum and built in 57-1; the leave routes keep their
  policy with no window check.
- **FR-A07** `GET/PUT /v1/businesses/:businessId/settings/staff-columns` (settings): read and replace the set; the
  `PUT` is idempotent (`Idempotency-Key`), audited, guarded by the new staff-app-columns permission (MY-Q5, Abu Salem: «أعمدة تطبيق الموظفين», `manage:staff-app-columns:business`, also for
  `staff_months_back`; built by issue #496, migration 0168, replacing the `manage:settings:business` that the merged 57c-1 used); the read is guarded by that permission or `read:settings:business` (MY-Q10 = PP-27.1: either permission is enough, so whoever can edit can also see). With MY-Q5 changed, the read accepts `read:settings:business` or the new permission instead of `manage:settings:business`, and `manage:settings:business` alone is refused on both routes (orchestrator technical decision, 2026-10-22).
- **FR-A08** `StaffColumnsPort.allowed(tx, companyId, businessId): ReadonlySet<StaffColumnCode>` in each consumer's
  `ports/` (Arabic JSDoc), returning the saved set or the MY-Q3 default **with `rating_average` removed until sub-PR 61-3 ships
  (the rating track resumes, RT-Q1)** (D-A7; 61-3 removes this filter: it stays in the stored default and the enum, but no consumer ever receives it), plus
  `monthsBack(tx, companyId, businessId)` (D-A14).
- **FR-A09** POS: «شغلي», «حضوري», «إجازاتي» screens in `apps/pos/src/my-work/`, `apps/pos/src/my-attendance/`,
  `apps/pos/src/my-leave/` (business-named folders, `CLAUDE.md` §7), reachable from the personal screen; generated
  client hooks, i18n keys, logical CSS; no fetch in components; nothing stored offline.
- **FR-A10** Admin: «أعمدة تطبيق الموظفين» settings page — one checkbox per allowed code with an example value, save,
  error states; UI tests assert the saved state is shown.

## A.4 Slice design

### Business rules

- **BR-A1** An employee sees only her own rows, chosen by the server from her session, never from a parameter (S-13).
- **BR-A2** A hidden column never leaves the server (D-A2).
- **BR-A3** The estimate is never stored and never shown as a number when the engine returns a named error (S-15).
- **BR-A4** Nothing in Part A writes money, attendance or ratings; it is read-only except the column and months settings.

### Schema

| Table | Change | Notes |
|---|---|---|
| `business_settings` | add `staff_columns text[] NULL` with `CHECK` (allowed codes, no duplicates) and `staff_months_back smallint NULL` with `CHECK (staff_months_back BETWEEN 1 AND 12)` (D-A14, MY-Q9, Abu Salem; the merged `BETWEEN 1 AND 24` stays in the database for now: issue #497 clamps a stored value above 12 to 12 on read, and the contract step that narrows the `CHECK` (an ADR-0038 data step clamping stored values first, then `NOT VALID` and `VALIDATE`) is issue #519) | expand-only; `NULL` = defaults (D-A6, D-A14); `UPDATE (staff_columns, staff_months_back)` grant to `pospay_app`; allowlist and privileges test updated |
| access catalog | four own codes (D-A4); one new settings code for the staff-app columns (MY-Q5, Abu Salem: `manage:staff-app-columns:business`; owner, general manager and business manager by default, grantable; built by issue #496, migration 0168) | defaults in a custom migration like ADR-0026's leave codes; device cells forbidden |

No new tenant table in Part A. The "my" queries add the indexes their `EXPLAIN` needs in the same migration (e.g.
`line_performers (company_id, employee_id)` if missing).

### Permissions

`read:service-sessions:own`, `read:commissions:own`, `read:attendance:own`, `read:ratings:own` (D-A4); the staff-columns
and months-back editor is the new staff-app-columns permission `manage:staff-app-columns:business` (MY-Q5, Abu Salem, replacing PP-18.5's `manage:settings:business`; built by issue #496, migration 0168).

### Error codes (`message_ar` / `message_en`, in `src/shared/errors.ts`)

- `MY_PERIOD_OUT_OF_RANGE` 422 — «الشهر ده برّه الفترة اللي تقدري تشوفيها.» / "This month is outside the period you can view."
- `STAFF_COLUMNS_INVALID` 422 — «الأعمدة دي مش مسموحة.» / "These columns are not allowed." (`details.codes`)
- `PRIVATE_VIEW_EXPIRED` 403 — «وقت العرض خلص. دخّلي الـ PIN تاني.» / "The private view has expired. Enter your PIN again."
  (D-A13: a missing, lapsed or mismatched private-view window on a live `STAFF_POS` session; the operator stays signed in)
- Reused: `UNAUTHENTICATED`, `FORBIDDEN`, `FEATURE_DISABLED`, `NOT_READY`, `IDEMPOTENCY_KEY_REUSED`.

## A.5 Delivery — sub-PRs (at most three subtasks each)

Manager-approved split: 57-2 stays incomplete until **57-2a and 57-2b**;
57-4 waits for both, with no UI scope change. D1–D3 and Q1–Q5 remain unchanged.
Original #894 is superseded unmerged at 3/3, with P1 unresolved for B. A starts
as a distinct unit at 0/3. Combined delivered A+B cap: 5600 ALL. See
`57-2a-manager-authorization.ar.md` preserves the original split authorization.
The manager withdrew the administrative wait for 68-1b/#897 in
`57-2a-ordering-authorization.ar.md`; no technical dependency on 68 exists, and
test-resource order is separate from merge eligibility. B stays planning only until A merges and its
separate query-hardening design is approved.

| PR | Result | Subtasks | Blocked on | Size |
|---|---|---|---|---|
| **A-0** | ADR-0010 addendum (docs only) | 1. Orders `StaffColumnsPort` (D-A3), worker orders `AlertRulesPort` (D-B14) and worker customers `BranchScheduleHoursPort` (D-B3). 2. module-map §3 rows + YAML | this spec merged | 60–120 |
| **A-1** | ADR-0010 addendum for the low-rating recipients (docs only) | 1. `RatingAlertRecipientsPort`, owned by API `customers` (`ports/`), read from `identity`: `managers(tx, companyId, branchId, roles)` → the active members holding one of those system roles with a scope that covers the branch (owner, general manager, business manager, branch manager; the `LOW_RATING` rule's role selectors, AL-Q3), and `commentReaders(tx, companyId, branchId, userIds)` → the subset who are the owner or hold the general, business or branch manager role and whose effective ratings-read permission (RT-Q7) at that branch allows it, DENY first (BR-B4, RT-Q7b). 2. module-map §3 row (`customers` → `identity`) + YAML; the identity adapter is built in 61-1 — **superseded by ADR-0010 addendum A-2 (61-1a): the API ports are withdrawn unbuilt; the reads are worker-owned and `customers → identity` stays** | this spec merged | 60–120 |
| **57-0** | Reception-device private view: ADR addendum (docs only) | 1. ADR-0019/ADR-0027 addendum for D-A13 (fresh PIN proof ≤ 60 s, a private-view window ≤ 5 min bound to the `STAFF_POS` session and operator, a server-enforced sliding 60 s idle expiry within that 5-minute life, clearing on leave/sign-out/replacement, `no-store`; «شغلي» and «حضوري» only, leave unchanged). 2. The auth-owned window store and its check, and the FR-A06b `SessionGuard` policy, named for 57-1. 3. — | this spec merged | 60–120 |
| **57c-1** | Column setting storage + port | 1. Contract (`StaffColumnCode` enum, GET/PUT schemas), migration (`staff_columns`, `staff_months_back` with `CHECK … BETWEEN 1 AND 12`, grant; one new permission, `manage:staff-app-columns:business`, MY-Q5, Abu Salem; the PUT uses it, and the GET `RequireAny(['read:settings:business', <the new permission>], { business: 'businessId' })`, MY-Q10). The merged 57c-1 (#468) used `manage:settings:business`, which issue #496 replaced with the new permission (migration 0168), and `BETWEEN 1 AND 24` with `NULL` = one month, which issue #497 changed in the domain and contract (default 2, range 1–12, a stored value above 12 read as 12); the database `CHECK` narrows to 1–12 in the contract step, issue #519. 2. Settings use case + routes + audit; the `RequireAny` guard exactly as spec 058 TD-13 specifies it (built here if 42-4a has not merged yet, otherwise reused); `StaffColumnsPort` readers (orders, commissions, customers and staff adapters — staff's serves the «حضوري» window of 57b-1 — + their module-map rows and YAML edges). 3. Unit + integration tests MY-13 (window part, through each adapter, staff's included), MY-17…MY-21, and the GET guard: a read-only holder and a manage-only holder each succeed, a holder of neither gets 403 | **A-0** (MY-Q3, MY-Q4, MY-Q5, MY-Q9 decided; the follow-up issues #496 and #497 align the merged code) | 260–380 |
| **57-1** | Own access for the staff app | 1. Four own codes + defaults migration, catalog, inventory tests. 2. ADR-0027 addendum (D-A5). 3. Own-check helper reuse + refusal tests MY-09…MY-12; the D-A13 reception-device path (PIN step-up and private-view window in `packages/auth`, the FR-A06b `SessionGuard` policy) + MY-13b, its killed-tab case included | **57-0** (MY-Q1 decided) | 180–280 |
| **57-2a** | Complete own tips API | Tips VISIBLE/HIDDEN, used shared live authority/context, month window, injected domain totals, HTTP/privacy/isolation/performance tests, OpenAPI + clients; no service-lines route/query/stub | 57-1, 57c-1, **A-0** | approved brief: 1700 ALL / refuse 3400 |
| **57-2b** | Complete own service-lines API | Separate approved query-hardening design must fix original #894 P1 before exposing the endpoint; planning only until A merges and design authorization | 57-2a | planned 1800 / refuse 3600 |
| **57-3** | Estimate API | 1. Commissions own query over the DRAFT projection (FR-A02). 2. Route + OpenAPI. 3. Tests MY-05, MY-06 | **row 50**, 57-1, 57c-1 (MY-Q6 and CS-Q30 answered) | 200–320 |
| **57-4** | «شغلي» screen | 1. POS screen + hooks + i18n. 2. Estimate card shell (renders "pending"; 57-5 wires it); the reception-device private view (PIN step, idle close, the throttled activity touch, cache clearing, D-A13). 3. UI tests (visible columns, hidden column absent, pending card, the PIN step and the closed screen after idle) | 57-2 | 240–360 |
| **57-5** | Estimate card wiring | 1. The card calls the generated `commission-estimate` hook (57-3) and replaces the pending state. 2. i18n for amount / «مفيش خطة» / recalculated note. 3. UI tests asserting the visible amount, the no-plan text and the hidden card when `estimated_commission` is not allowed (MY-05, MY-06 screen side) | 57-3, 57-4 | 120–200 |
| **57b-1** | «حضوري» API | 1. Staff own query (FR-A04, with the MY-Q7 correction shown as the new time and the «اتعدّل» mark only) + `EXPLAIN`. 2. Route (FR-A06b policy) + OpenAPI + clients. 3. Tests MY-14, MY-15, the API part of MY-13b for attendance + access | 57-1, 57c-1 (months window) (MY-Q2, MY-Q7, MY-Q9 decided) | 220–320 |
| **57b-2** | «حضوري» and «إجازاتي» screens | 1. Attendance screen, opened on the reception device through the private-view flow built in 57-4 (PIN step, idle close, cache clearing; reused, not rebuilt). 2. Leave screen on the ADR-0026 routes, with no PIN step (D-A11). 3. UI tests MY-16 and MY-13b's «حضوري» case (the PIN step, the closed screen after idle) | 57b-1, 57-4 | 260–380 |
| **57c-2** | Admin column screen | 1. Settings page: the columns and the months-back setting (D-A14; 1–12, default 2, MY-Q9). 2. i18n. 3. UI tests (saved columns and months visible) | 57c-1 | 160–240 |

---

# Part B — Ratings and alerts (rows 58, 59, 59b, 60, 61, 62)

## B.1 Scope and decisions record

> **RESUMED (RT-Q1, Abu Salem 2026-10-22; Waleed in chat the same day: «نرجّعها دلوقتي (أبو سالم)»): the rating track is back in the plan.** Waleed's PP-18.9 had postponed
> the rating messages to the end of the project; Abu Salem picked the link design instead (computed from the request's id with a
> secret key held only in Dokploy, in memory at send time, a versioned key, a new ADR), and rows 58-1, 58-2, 59-1, 59-2,
> 59b-1…59b-3, 60-1, 60-2, 61-1…61-3, the docs PR A-1 and the low-rating part of 62-3 return to the plan (58-3 does not,
> RT-Q10 below). Their design below is the plan, with RT-Q2 (copy approved as proposed), RT-Q3 (a switch, off at first) and RT-Q4
> (the last close of the day; an overnight interval belongs to the day it started) recorded as decisions: wherever the
> text below offers a branch for another answer of those three, the answered branch applies. Also decided for the track: RT-Q5 (a
> visit recorded more than 30 minutes after its day ended gets no message, RT-Q14), RT-Q6 (the current month with its count; shown from the first rating) and RT-Q7
> (a new ratings-read permission for the owner and the three managers; comments only for them, RT-Q7b). RT-Q8 (the four managers, in-app), RT-Q9 (the recommended content, the comment in-app only),
> RT-Q10 (**no** restore in this phase; sub-PR 58-3 is not built) and RT-Q12 (all first names) are decided too;
> RT-Q1 is answered (the link design above) and RT-Q13 too (its own permission); **RT-Q11 (where the public page is hosted) is answered:
> a rating-only copy of `apps/menu` on its own address** (batch 46). **The alert rules proceed as before:** 62-1,
> 62-2, 62-2d, 62-2b, 62-2c, 62-4 and 62-3 (AL-Q7 answered, PP-29.1); the `LOW_RATING` kind joins them with 61-1.

**In:** the rating request lifecycle (schedule, claim, send, expire), the public page with submit and opt-out, the
attribution and averages, the low-rating alert, and the alert-rules screen with its master switch, which replaces every
interim rule shipped so far.

**Not in Part B:** ratings affecting commission (D-41, D-14); Google review cards and loyalty (Phase 4); SMS; a customer
account or history page; marketing messages; delivery of email/WhatsApp to team
members, deferred to a later row 62b after an ADR on reading team contacts (AL-Q6, PP-18.26).

| ID | Decision (technical; none is an owner question) | Alternative rejected |
|---|---|---|
| D-B1 | Customers owns `rating_requests`, `rating_performers` (the claim snapshot), `ratings` and `rating_attributions`. All are tenant tables: PK `(company_id, id)`, FORCE RLS, tenant-qualified FKs, negative isolation tests in the PR that creates them | one table with arrays (no FK to employees, no index per performer) |
| D-B2 | A **new worker `customers` module** consumes `ServiceSessionRecorded`, `ServiceSessionLinesAdded` and `ServiceLineChanged` (module-map §4 already names customers as a consumer) and upserts the day's request: SCHEDULED, `due_at` moved by each new active session, `NO_ACTIVE_LINE` reopened (S-2, S-3). **The event is only a trigger, never the state:** from it the consumer takes `(company, business, customer)` and the session's `branch_id` and `occurred_at` (all three events carry them), **resolves the stored request day first** (`service_sessions.rating_request_day` when already set or matching a pre-deploy request row covering `occurred_at` at cutover, else — for a visit outside the pre-cutover cohort only — `requestDayOf` over `occurred_at` and that branch's effective timezone and hours, read through `BranchScheduleHoursPort`, D-B3; a visit in the pre-cutover cohort that no request proves resolves to **no** day at all, so the attempt ends with `PRE_CUTOVER_UNRESOLVED` before any request row is locked or created; never the event's `business_date`), and only then locks that day's request row `(company, business, customer, day)` (insert-or-lock), **persists `rating_request_day` once under that lock** (rolling back and retrying on the winning persisted day if a concurrent writer settled a different day), and **reads the authoritative day state through `DaySessionsPort` on every delivery** (the sessions anchored to that day under D-B3's rule, FR-B06), recomputing branch, `due_at` and deadline from the latest active session it returns (or `NO_ACTIVE_LINE` when none). So reordered or replayed `ServiceLineChanged` deliveries, opening-hours edits after first evaluation, and a cancel that makes an earlier session the latest again all converge without any per-line revision table; `consumed_events` only dedupes event ids | a per-line scheduling projection with applied revisions (a second copy of orders' line state to keep in step; the claim reads `DaySessionsPort` anyway); computing schedules in the API request path (the recording transaction must not grow); recomputing a visit's request day from newer opening hours on later replays |
| D-B3 | The rating **day** is derived on first evaluation from the session's `occurred_at` **in the effective timezone of the session's branch** (D-10, read with the hours below), not orders' `business_date`, which can differ near midnight when the branch zone is not the business zone, and is **persisted once on `service_sessions.rating_request_day`** (PP-286 T-3 / #452 item 1, immutable after first set, backfilled at cutover for pre-deploy visits matching an existing `rating_requests` row); `rating_requests.business_date` stores that request day (SPEC §4's column name). Once stored, scheduling, event replay, bootstrap, `DaySessionsPort` filtering and the claim reuse that stored `rating_request_day` instead of recomputing from later `opening_hours` edits; only sessions with `rating_request_day IS NULL` **and outside the pre-cutover cohort** compute it via `requestDayOf(occurredAt, zone, openingHours)`, so a `NULL` day in the pre-cutover cohort never becomes a computed one. **A visit recorded before the cutover whose day no request proves stays without a stored day forever** (PP-286 T-3 / #452, owner answer 2026-11-29 «ما نبعتش للزيارة دي (المقترح)»): the immutable cohort marker `service_sessions.rating_pre_cutover` is `true` for every visit that existed when `0273` ran and `false` for every visit recorded after it, so such a pre-cutover visit is never resolved from the branch's present `opening_hours`, never borrows another branch's cutoff, and never joins a rating request, its performers or its attribution. A pre-cutover visit whose day the `0274` backfill proved keeps its stored day and stays eligible, and a visit recorded after the cutover is unaffected even when its own occurrence is backdated. The closing time is read from the branch's `opening_hours` (ISO weekday intervals, `packages/contracts/src/tenancy/opening-hours.ts`) for that request day's weekday, in the same zone. **Each session belongs to exactly one request day**, computed by one pure function `requestDayOf(occurredAt, zone, openingHours)` in `customers/domain` **for every session outside the pre-cutover cohort** (a pre-cutover session whose day no request proves belongs to no request day at all, and is counted in no request): by default the session's own branch-local calendar date. **A visit after midnight inside an opening interval that started the day before (an overnight interval such as 18:00–02:00) belongs to the day the interval started (RT-Q4, PP-18.12):** a 00:30 visit in 18:00–02:00 joins the previous day's request and uses that weekday's interval and its 02:00 close; That one rule selects the event's key (D-B2), the request row, the sessions the consumer and the claim read (FR-B06) and the attribution, so no session is ever counted in two requests: visits at two branches of one business share a request only when their request days are equal. Near midnight, a 23:30 visit at a Kuwait (UTC+3) branch on day D and a 00:10 visit at a Dubai (UTC+4) branch on D+1, which is 20 minutes earlier as an instant, are two requests, each scheduled from and attributed to its own session (RT-01b). **The hours reach worker `customers` through `BranchScheduleHoursPort`**, defined in worker `customers/ports/` (`hours(tx, companyId, branchId)` → `{ opening_hours \| null, time_zone }`, on the caller's transaction) and implemented by an adapter in worker `customers/persistence/`, bound at the worker root, that calls a new public reader of the worker `tenancy` module, `branchScheduleHours(tx, companyId, branchId)`, over the existing `customers → tenancy` arrow with its own `reads` line (not an injected callback; ADR-0010 addendum §3), the same shape as its existing `branchPlace` and `businessTimeZone` readers (CLAUDE.md §4.1: a cross-module read goes through the consumer's port). The port is new, so it is listed in the **A-0 ADR-0010 addendum** and 59-1 waits on A-0. The 59-1 consumer and the claim's reschedule (D-B5) both call it. The pilot is all `Asia/Kuwait`; the function takes both zones as inputs and tests a branch whose zone differs from its business's. The pure function `ratingSchedule(lastSession, openingHours, tz)` → `{ due_at, send_deadline \| null }` lives in `customers/domain` with exhaustive unit tests, including a visit at 23:30 branch time whose business-zone date is the next day; among several intervals the last close of the day counts (RT-Q4, PP-18.12) | orders' `business_date` (business zone: the wrong weekday and day key for a branch in another zone), or the customer's locale |
| D-B4 | **Not built in 59b-2a** — the claim core merges dormant, and the discovery scheduler lands with the later sub-PRs 59b-2b/59b-2c. **Replaced in 59b-2b by PP-98 option A:** the scheduler that landed traverses a Redis-fenced ascending id sweep over the `SCHEDULED` rows only, read through the partial index `rating_requests_scheduled_id_idx` (PP-109.1), with a captured upper bound `H` and a bounded retry map (ADR-0010's 59b-2b addendum), not the database keyset of this row; the per-company scheduler name, the on-demand registration and the trigger-as-event-only rule stay. **Discovery** of due work follows ADR-0037: a per-company BullMQ scheduler `rating-claims-<companyId>` registered on the first scheduling event of the company and repaired on every later one. **The 59b-2a design that was replaced** — job data `{ companyId, after? }` with the optional bounded keyset `(due_at, id)` advancing through `job.updateData` on success and isolated failure so retries and the next iteration never restart a stale page, and the job paging due rows with `FOR UPDATE SKIP LOCKED` inside `withTenant` — is not what runs: the job data is `{ companyId }` only, the page read takes no lock (the traversal is a keyset walk over ids, and `SKIP LOCKED` is used only when the individual request is locked for the claim), and the cursor lives in the Redis state, so a trigger never rewrites it | a cross-tenant query (`pospay_app` has no such access, ADR-0003) |
| D-B5 | **Claim** (one transaction per request, 59b): lock the customer row (the lock order ADR-0011 §3 shares with page opt-out), then the request; recheck `opted_out_at` (→ `OPTED_OUT`), the deadline (→ `PAST_DEADLINE`), read `DaySessionsPort` (orders, injected callback at the worker root, module-map §3) for the request's day under D-B3's rule (FR-B06): a newer session moved `due_at` → reschedule; no active line → `NO_ACTIVE_LINE`; else snapshot the performers, read their first names through `PerformerNamePort`, store `token_hash`, the `token_key_version` of the key it derived the token with (the version in force at the claim) and `expires_at = claim instant + 7 days`, set SENDING and append `RatingRequestReady` | reading the projection (it may be stale by design, ADR-0010) |
| D-B6 | `RatingRequestReady` carries what ADR-0018 §1 requires: stable event id, the customer's canonical E.164 phone and `locale`, channel WHATSAPP, template `rating_request` and revision, safe parameters (`customer_first_name` — the first word of `customers.name`, passed through the ADR-0037 §4 display-name rules and omitted if RT-Q2 picks the no-name option —, business name, the performers' first names per RT-Q12 (all of them; more than 3 → «فريق <business>»), `rating_request_id`), `token_key_version` (the key version stored at the claim, D-B5, D-B7), and `send_deadline`. **Never the token** (ADR-0018 §1, ADR-0011 §1) | putting the link in the event |
| D-B7 | **Token transport** = RT-Q1 (answered by Abu Salem, batch 40, 2026-10-22, binding; the recommended option, replacing Waleed's postponement; Waleed in chat 2026-10-22: «نرجّعها دلوقتي (أبو سالم)»). ADR-0011's proposal: the token's random part is a keyed, domain-separated 256-bit HMAC of `(company_id, rating_request_id)`, derived only in the sender's memory by a restricted codec injected at the worker root only, since the API verifies a presented token by its hash and never needs the key (PP-86.2, Waleed 2026-10-30; the codec lives in `packages/auth`, PP-86.1, ADR-0057); the key lives only in Dokploy secrets and carries a version number (a key id) so it can change later without breaking links already sent; customers stores only the full-token hash and the version of the key that produced it (`token_key_version`, set at the claim with `token_hash`); the sender derives the link with that stored version, never with the newest one, so a key rotated between the claim and the send cannot make a sent link fail its hash check. A new ADR records it (59b-1). No `rating_request` template is enabled and no rating message is sent before 60-1, 60-2 and 61-1 are deployed and verified (59b-3, SC-004) | storing the plaintext or an encrypted token (ADR-0011 forbids it silently) |
| D-B8 | `SENT` is recorded when worker `customers` consumes the notification outcome of its own `rating_request` attempt (`NotificationDelivered`). **Correlation:** the claim stores the `RatingRequestReady` outbox event id in `rating_requests.ready_event_id` (unique per company); the consumer matches the result's `source_event_id` and `template_key = 'rating_request'` (`notificationResult` in `packages/contracts/src/notifications.ts`) inside `withTenant(company_id)` and ignores every other result. A `FAILED`, `EXPIRED` or `SUPPRESSED` outcome leaves the request SENDING, never resent (S-5). This adds a `notifications ⇒ customers` event row to module-map §4 and an ADR-0010 addendum | dropping SENT (SPEC §10 names it) |
| D-B9 | **Submit** follows ADR-0011 §2 for validation and token consumption: validate stars/comment, `withTenant(candidate)`, lock the request, sample the Clock, atomic consume `UPDATE … RETURNING`, then insert the rating and one `rating_attributions` row per snapshotted performer. ADR-0010 addendum A-2 supersedes §2's event clause: only when stars ≤ 2 (`isLowRating`), append `LowRatingSubmitted` `{ schema_version: 1, rating_id, request_id, business_id, branch_id, stars }` before committing. The public transaction has no rule read, identity read, names or comment in the event. Worker `customers` reads the `LOW_RATING` rule **and the master switch `alerts_enabled` in one statement — that single read is the rule snapshot** — and composes any `LowRatingReceived` in a separate tenant transaction. `decidedAt = clock.now()` timestamps the recorded `low_rating_notices` row and governs the identity reads (`recipients.managers` / `commentReaders` membership and override expiry); a rule or master-switch change committed after the snapshot does not flip that decision (BR-B4, BR-B5, M2). A worker failure cannot roll back the committed rating. | attributing at submit time from the current lines (S-4) |
| D-B10 | The public routes are API routes in `customers/http` with one `@Public()` each and the explicit token capability check (ADR-0011 §4): `GET /v1/ratings/view` (returns `{ business_name, state: 'open' \| 'submitted' }` only: `submitted` when `consumed_at` is set, so a reloaded used link renders the completion state ADR-0011 §4 requires, with opt-out still offered until expiry; never the stars or the comment), `POST /v1/ratings/submit`, `POST /v1/ratings/opt-out`. The token travels in a dedicated, redacted header; the link carries it in the URL fragment | the token in a query string (proxy logs) |
| D-B11 | The per-IP limiter runs **before** token parsing, in Redis, keyed by the verified proxy-derived IP, shared by the three routes; missing Redis fails closed (ADR-0011 §4) | in-memory limits (several API containers) |
| D-B12 | Averages are computed on read from `rating_attributions` (no stored average), within the RT-Q6 window (**the current calendar month in the business timezone** (D-A9), with the number of ratings beside the average: RT-Q6a, Abu Salem 2026-10-22, replacing Waleed's PP-18.14 «last 90 days»), shown from the **first** rating (PP-18.15, against the recommended minimum of 3), rounded half up to one decimal for display only | a stored running average (drifts, needs repair) |
| D-B13 | **Alert rules** live in settings: `alert_rules`, one row per kind for the business and, optionally, one per kind for a branch that overrides it (AL-Q2, PP-18.22: «نشاط، والفرع يغيّر»). `branch_id NULL` is the business rule; a branch row replaces the business rule for that branch's events (all its fields: on/off, recipients, channels, delay or lead), and deleting it returns the branch to the business rule. **Recipients are chosen by role** (a «مدير الفرع» recipient on a kind with no branch: AL-Q7, §3) (AL-Q3, PP-18.23): a rule's recipients are a list of selectors, `ROLE` (owner, general manager, business manager, branch manager, each in the scope of the event's branch; editable), `PERMISSION_HOLDERS` (for example `read:files:business` for `DOCUMENT_EXPIRING`, `decide:attendance-change:company` for `ATTENDANCE_CHANGE_REQUESTED`) and `CONTEXT` (the requester, the employee herself). The last two come from the code defaults table per kind, are shown read-only on the screen and can only be switched with the rule; `PERMISSION_HOLDERS` resolves through identity's effective-permission reader, so personal ALLOWs, custom roles and DENY precedence apply exactly as today (ADR-0040); **on `DOCUMENT_EXPIRING` the permission filters the role candidates (issue #489):** with no role chosen (the default) the recipients are every effective holder of `read:files:business` at the employee's business; with roles chosen they are the role candidates (a «مدير الفرع» is a manager of the employee's primary branch, AL-Q7) that also hold it, an intersection, never a union, so a primary-branch manager without the permission and a holder outside the chosen roles both get nothing (62-2d); absent = the AL-Q5 default (PP-18.25, §B.4) from one code-side defaults table. **The master switch is per business** (`business_settings.alerts_enabled boolean NULL`, `NULL` = on): AL-Q2 was asked about the rules, and the master switch is the business-wide stop of AL-Q4's example (a holiday week); a branch stops its own alerts by switching kinds off in its override. It covers every team alert, managers' and employees' (AL-Q4, PP-18.24), and never the customer rating requests (D-B16). `AlertRulesPort.rule(tx, companyId, scope, kind)` with `scope = { businessId, branchId \| null }` returns the effective rule with the master switch applied: the branch's override when the event has a branch and an override exists, otherwise the business rule; kinds without a branch (statements, document expiry) pass `null` and get the business rule. **Who edits:** the new alert-rules permission «إدارة التنبيهات» (AL-Q1, Abu Salem 2026-10-22: proposed code `manage:alert-rules:business`, owner, general manager and business manager by default, grantable; it replaces Waleed's PP-18.21 `manage:settings:business`; issue #495 moved 62-1's guards and access check to it) for the business rules, the master switch and every branch override; the permission is business-scoped, so no branch-scoped code is added and a branch override is written only by a caller holding it for the whole business: the routes' guard target is the business alone (`{ business: 'businessId' }`, no branch), which a `BRANCH`-scoped grant never covers (`covers`, `identity/domain/access.ts`), so a grant limited to one branch cannot change that branch's override; the use case also evaluates the branch as a target, so a DENY on that branch refuses its override (ADR-0003 §4) | a JSON blob per business (no per-kind audit, no `CHECK`s); a per-branch master switch (one business-wide stop, and a branch already overrides each kind) |
| D-B14 | Worker emitters read rules through a **minimal worker `settings` module** exporting a read function on the caller's transaction (the worker `tenancy` / `identity` shape, ADR-0037 §2); recipient user ids still come from identity's scoped-role read (`forBranch(…, roles)`), with roles now from the rule instead of `interimNotClockedInRule`. Worker **orders** reading `AlertRulesPort` is a port ADR-0010 does not list: it lands in the ADR-0010 addendum of docs PR A-0 before 62-3 and before spec 057's 057-3b (the discount self-approval bell, DA-Q11), its second consumer | the API pushing rules to the worker |
| D-B15 | A rule change applies to events emitted **after** it commits; nothing is re-sent or back-filled, except the one-time document-expiry attachment spec 033 already contracts (S-17, S-18). **Periodic alerts record suppression:** when the not-clocked-in or break-not-returned job finds a candidate while its rule or the master switch is off, it writes the same ledger row it writes for a sent notice (`attendance_not_clocked_in_notices`, the break ledger) with `suppressed_at` set, no recipients and no notification, so that candidate is never emitted later when the rule turns back on. **The two break kinds share one ledger row per shift, and the row records which kind it suppressed** (`suppressed_kind` = `NOT_RETURNED` or `RETURNED_OTHER_BRANCH`, set together with `suppressed_at`): a `NOT_RETURNED` suppression (no return yet) stays open for one decision only. If her first valid return after break-out is at another branch, then the effective `SHIFT_BREAK_RETURNED_OTHER_BRANCH` rule (rule and master switch) decides under the employee lock: on, the row converts in place into the other-branch notice (both columns cleared, notice written once); off, the row is closed for good (`suppressed_kind` becomes `RETURNED_OTHER_BRANCH`, `suppressed_at` kept), so turning the rule on later never sends it. A first return at her own branch, or no return, does nothing. A `NOT_RETURNED` suppression is never turned into a not-returned notice, and a row suppressed as `RETURNED_OTHER_BRANCH` is terminal, even if that return is voided later | replaying past events when a rule turns on |
| D-B16 | **Rating-request switch (RT-Q3), separate from `alerts_enabled`:** customers owns `rating_settings` (one row per business once saved, `requests_enabled boolean NULL`). `NULL` means off (RT-Q3, PP-18.11: a switch, off at first), read from one code constant. Written by `PUT /v1/businesses/:businessId/rating-settings` (customers/http, idempotent, audited `customer.rating_requests_switched`, permission = `manage:rating-requests:business` (RT-Q13, Abu Salem 2026-10-22: its own permission «إدارة رسايل التقييم», held by the owner only at first and grantable; not the alert-rules permission as Waleed's PP-20.4 had it)), read by `GET` on the same path; the toggle sits on the settings page from 59-2 and moves into the alerts screen with 62-4 (RT-Q3's recommended place). The master switch never changes it (AL-Q4, PP-18.24: team alerts only). 59-1 reads it before inserting a request (off → no row); the claim (D-B5) rechecks it, and a request found switched off is `CANCELLED` with `cancel_reason = 'REQUESTS_OFF'` | one flag in `business_settings` (settings module; customers may import only `tenancy`, so it would need a new port and an ADR-0010 change), or reusing `alerts_enabled` (AL-Q4 keeps customer messages outside the team master switch) |

## B.2 User scenarios and acceptance criteria

People as in §1. Tests R1–R10 are SPEC §11's; the ADR-0011 §6 list is copied into PRs 58–60 as named tests.

### Story B1 — Scheduling (row 59, P1)

- **RT-01** (R2) نورة's 15:10 session schedules one request due 16:10, deadline 22:30; a second session at 17:00 at
  another branch of the same business moves it to that branch's day and closing; a session in another **business** of
  the company creates a second request (R9).
- **RT-02** (R2b) A 21:30 visit with a 22:00 close is due at 22:00 and is claimed and dispatched within the grace with
  the clock advancing through claim and dispatch.
- **RT-03** (R10) All her lines cancelled → `NO_ACTIVE_LINE`; a new active session before the deadline reopens it.
- **RT-04** (R7) A claim after the deadline → `PAST_DEADLINE`; an event reaching notifications after it → attempt
  `EXPIRED`, not sent.
- **RT-05** A branch with no opening hours → `send_deadline = NULL` (S-2). RT-Q5 (PP-18.13): a session recorded after
  its request day ended is left out of the day's sessions for scheduling and the claim. **The day ends at the close of its last open
  interval** (02:00 for an 18:00–02:00 day, the overnight tail included, RT-Q4), or at the branch-local midnight when
  the branch has no opening hours. **RT-Q14 (Waleed, 2026-10-22, batch 46; issue #452):** a session whose request day (by its
  `occurred_at`, D-B3) is D and that is recorded 30 minutes or less after D's end is on time and rated, the same
  allowance as S-2's send window; recorded later it is a late entry. The allowance never moves a session's request day. One pure predicate `isLateEntry(recordedAt, requestDay, zone, openingHours)` in
  `customers/domain` (late = recorded more than 30 minutes after the day end), applied inside `sessionsOfDay` so
  scheduling and the claim use the same rule. A 00:30 visit in 18:00–02:00 recorded at 00:31 or at 02:30 is on time;
  recorded at 02:31 it is late. A 22:15 visit at a 22:00 close recorded at 22:15 is on time and rated; in a branch with no opening hours a 23:50 visit recorded at 00:15 is on time for its own day, while a visit at 00:15 belongs to the next day. This holds with
  or without opening hours; a day whose only sessions are late entries gets no row; a late entry added to a day that
  already has a request does not move it.
- **RT-01b** Two branches of one business, Kuwait (UTC+3) and Dubai (UTC+4), neither with an interval crossing
  midnight: a 23:30 Kuwait visit on day D and a
  00:10 Dubai visit on D+1 (20 minutes earlier as an instant) make two requests; D is due from the Kuwait session at
  the Kuwait close, D+1 from the Dubai session at the Dubai close; the events delivered in either order give the same
  two rows; each claim snapshots only its own session's performers (scheduling part in 59-1, claim part in 59b-2).
- **RT-06** RT-Q4 (decided): a split day (10:00–13:00, 16:00–22:00) and an overnight interval (18:00–02:00), including
  a 23:00 and a 00:30 visit in that interval: one request on the start day with the 02:00 close (D-B3, RT-Q4), and
  `requestDayOf` unit tests. Settled
  either way (S-2): a 22:15 visit at a 22:00 close is due at once and claimable until 22:30; at 22:31 → `PAST_DEADLINE` (recorded at 22:15 it
  is on time, RT-05, RT-Q14).
- **RT-07** RT-Q3 (decided: a switch, off at first): a business with rating requests switched off schedules nothing (59-1), and a request
  found switched off at the claim is `CANCELLED` with `REQUESTS_OFF` (59b-2). Both exist only if RT-Q3 keeps the switch.
- **RT-08** Bootstrap (FR-B02b): sessions recorded before 59 ships schedule only requests whose deadline is still ahead;
  expired deadlines never trigger historical ratings (spec 050); checkpoint restart, coverage count and the
  consumer-start/live-write race of FR-B02b.

### Story B2 — Claim and send (row 59b, P1)

- **RT-09** (R3) A request crashed in SENDING is not resent; a notifications redelivery with an attempt row is not
  resent; two workers claim once.
- **RT-10** (R4) Attribution = the performers read at the claim; a cancel before the claim removes a performer; one
  after it does not; a performer change (spec 055) before the claim changes who is rated.
- **RT-11** (R8) A cancellation not yet seen by any projection still blocks the send (authoritative read).
- **RT-12** (R6) A STOP committed between the suppression check and the attempt is impossible (both under the phone
  lock, ADR-0013).
- **RT-13** Page opt-out racing a claim, both commit orders: opt-out first → `OPTED_OUT`; claim first → that one
  request may still be delivered (S-10).
- **RT-14** The event, job, logs and traces contain no token and no link (ADR-0018 §1); the phone appears only where
  ADR-0018 allows it.
- **RT-14b** (D-B7) Claim, then rotate the key, then send: the claim stores `token_hash` with `token_key_version` 1 and the
  event carries it; the key is rotated to version 2 before the sender runs; the sender derives the link with version 1 and its
  hash equals the stored `token_hash` (the page accepts the link); a request claimed after the rotation stores version 2; an
  unknown version in the event → the send fails closed with no link built.

### Story B2b — The 59b-2b acceptance suite (row 59b, P1)

The 59b-2b acceptance suite (§6 of the slice brief) names the tests that hold the claim scheduler to its
contract. The claim-path tests run against a real ADR-0006 database clone and their own Redis prefix;
the processor's registration tests run against Redis and BullMQ alone, and the dormancy test boots
`main.ts` with stubbed environment variables. None of them settles for "the mocked sender was not
called".

**Scheduler, fairness and fencing (delivered):**

- `retained_1200_reaches_tail_without_epoch_reset` — 1,200 due rows with the token unavailable under F75/R25: the
  original tail is reached inside the bound, no ten-turn reset happens, admitted retries are retained, and restoring
  the tokens yields exactly one ready event per eligible request.
- `sustained_arrivals_do_not_extend_captured_sweep` — rows inserted above `H` on every turn keep `H` fixed, the original
  tail is still reached, both lane budgets are honoured, and the next sweep admits the arrivals.
- `late_commit_and_insert_behind_cursor_join_next_sweep` — an insert held uncommitted across the capture and the page,
  committed after its id was passed, and a smaller id inserted at the same time: both are reconsidered within the
  bound instead of being claimed as snapshot members.
- `moved_earlier_and_future_due_are_reconsidered` — a row whose `due_at` moves earlier after a forward visit, and a row
  that only becomes due later: both get a bounded next-sweep or capped-retry visit, and the id progress does not change.
- `locked_page_candidate_is_enrolled` — another transaction holds the request lock: discovery still includes the id, the
  individual claim skips it instead of waiting, the retry is retained, and releasing the lock yields one claim and one event.
- `two_workers_expired_owner_cannot_regress_state` — worker A is held past the lease expiry while B advances: A's page
  writes, settlements, renewals and releases are all rejected, the recovery is bounded, and each successful claim yields one event.
- `recreated_state_rejects_all_old_fences` — only the test company's state is deleted while A holds work, and B recreates it
  with a fresh incarnation and the same numeric version: A can neither mutate nor delete B's state, including a retry ack.
- `crash_before_page_enrollment` — a crash after the SELECT and before the CAS: the cursor is unchanged and no journal
  exists.
- `crash_after_page_enrollment` — a crash after the CAS and before the claim: the journal is fully recoverable and the
  next turn completes the page.
- `a_lost_enrollment_reply_is_reconciled_by_the_next_turn` — a lost CAS reply: the page-id reconciliation prevents a loss
  and the next turn claims every row of the page.
- `a_rolled_back_claim_leaves_no_trace_and_the_next_turn_claims_it_once` — the claim's UPDATE and outbox insert are rolled
  back inside the transaction: the row stays `SCHEDULED` with no event, and the next turn yields exactly one committed claim
  and one `RatingRequestReady` event for it.
- `an_uncertain_commit_keeps_the_row_sending_without_a_second_claim` — the commit lands and its reply is lost: the row stays
  `SENDING` with exactly one event, and the uncertainty is retained instead of being claimed twice.
- `a_lost_settlement_reply_keeps_the_request_in_the_retry_map` — the settlement runs and its reply is lost: the request stays
  in the retry map, nothing is removed prematurely, and the next turn completes it.
- `the_turn_stops_at_its_ceiling_instead_of_losing_its_fence` — the lease is shorter than the turn ceiling, so a renewal before the
  ceiling extends `leaseUntil` and a later renewal near the ceiling answers `LIMIT`: the turn ends `LIMIT_REACHED` with no fence-loss
  diagnostic, no claim starts after the ceiling, and the journal is completed by the next turn.
- `renew_extends_only_the_retry_leases_of_the_same_owner` — the owner's renewal extends the retry entries it holds, so the
  settlement still succeeds after the entry's original lease would have expired; an entry held by another owner is not extended.
- `a_removal_only_settlement_is_stored_against_the_full_byte_cap` — with a small reserved cap a `TERMINAL` settlement succeeds
  although the state is above `maxBytes − reserveBytes`, while an insertion at the same size reports the overflow.
- `the_sweep_visits_only_scheduled_rows_through_the_partial_index` — `SCHEDULED`, `SENDING`, `SENT` and `CANCELLED` rows are
  interleaved by id: the upper bound is the largest `SCHEDULED` id, the pages return exactly the `SCHEDULED` ids in order with no
  skipped id, and both sweep statements plan on `rating_requests_scheduled_id_idx` with no sequential scan and no sort (PP-109.1).
- `a_recovered_page_is_worked_within_the_turn_budget` — a page journaled under a wider budget is resumed with
  `{ forward: 2, retry: 25 }`: the turn serves exactly its budget, the rest stays in the journal, the sweep is not closed, and the
  next turn completes the page.
- `a_retry_entry_whose_row_became_terminal_is_settled_terminal` — a request whose claim failed is in the retry map, and its row is
  cancelled from outside: the forward lane never visits it, and the retry lane's point read settles it `TERMINAL` and drops it from
  the map.
- `a_missing_state_ends_the_turn_and_records_the_fence_loss` — the state key disappears mid-turn: the reply is `MISSING`, the turn
  ends `FENCE_LOST`, and the fence loss is recorded with the reason `MISSING`.
- `a_retry_entry_without_its_eligibility_is_refused_and_never_written_over` — state JSON that parses but whose retry entry has no
  eligibility: every command answers `CORRUPT` and the key stays byte-for-byte unchanged.
- `a_journal_entry_without_its_work_token_is_refused_and_never_written_over` — the same for a journal entry without its work token.
- `a_state_without_its_fence_fields_is_refused_and_never_written_over` — the same for a state without its incarnation.
- **Issue #840 — Lua corruption contract (no activation or migration).** Every command validates the stored
  snapshot before inspecting a fence or mutating it: required counters are safe integers in their valid range,
  required flags are booleans, optional fields have their documented types, ownership/reservation fields are
  complete groups, and sweep/page fields agree with the phase. Malformed state returns `CORRUPT`, without a Lua
  exception, and preserves the exact stored bytes after each command.
  `page.entries` must have contiguous positive numeric keys; named, sparse, mixed and null-bearing entries are
  refused. `retries` remains the request-id-keyed map specified by ADR-0010, with nonempty string keys and valid
  retry records, not a new array wire format (original finding `#785/discussion_r4475811730`). Empty tables remain
  valid because Redis cjson represents empty arrays and objects identically. The historical optional
  `sweepOverflowCount` keeps the existing missing-means-zero behavior of `settle`/`finish`, but is checked when
  present. Released owners may leave retry reservations intact; expired leases and drained pages remain valid.
  Page progress requires `page.throughId == cursorId`; a cursor requires a page and cannot exceed `upperId`.
  Remaining journal request IDs are strictly ascending in `(page.fromId, cursorId]`, and work tokens are unique.
  Settling a tail entry preserves the cursor, so the final remaining entry need not equal it. Enrollment refuses
  duplicate work tokens with `LIMIT` before writing. A positive `sweepOverflowCount` requires reconciliation;
  historical cumulative overflow alone does not. Capacity and encoded-byte overflow return `LIMIT` without
  storing when either overflow counter is already `MAX_SAFE`; numeric cjson encoding remains tracked in #887.
  Retained retry tickets are unique and strictly below `nextTicket`, matching atomic allocation/requeue and
  byte-overflow rollback. Gaps between tickets and arbitrary map insertion order remain valid.
  Writer inputs preserve this state contract: fractional or unsafe-integer lease/backoff/turn durations are
  rejected as configuration errors before Redis, without rounding. Invalid empty/missing/non-string sweep/page
  IDs return `LIMIT` before mutation and preserve bytes. Valid integer-duration settings, zero backoff and nonempty IDs remain valid.
  The bounded fourth exception on #888 rechecks the selected state in every Lua `store` before encoding or `SET`.
  An out-of-range derived timestamp or empty stored upper bound returns `LIMIT` with the original version and
  unchanged bytes; refused fresh creation returns `LIMIT`/0 and creates no key. Existing fence/phase precedence,
  zero/negative-duration semantics and representable clamped timestamps are preserved. This pre-encoding check
  does not repair the separate cjson numeric precision issue #887.
  These cases require real Redis Lua contract tests, including all ten commands and successful lifecycle controls.
- `an_invalid_job_fails_once_without_retries` — a job whose data fails the contract is an unrecoverable error: it fails once with
  `RATING_CLAIMS_JOB_INVALID` and is not retried.
- `closes_the_queue_and_the_clients_even_when_the_worker_fails` — when the worker's close fails, the queue and the Redis clients are
  still closed and the first error is rethrown.
- `retry_failures_rotate_and_preserve_forward_budget` — `SKIPPED`, `TOKEN_UNAVAILABLE` and errors including a permanently
  failing oldest row: the tickets rotate, the retry bound is finite, the forward visits continue, and the deduplication
  covers leased retries.
- `retry_saturation_uses_reported_reconciliation` — with a lower capacity the forward lane continues, the overflow
  evidence and the reconciliation flag are set, no admitted retry is evicted, and the overflowed rows are revisited by the sweep.
- `tenant_isolation_covers_state_and_claims` — the same request id in two companies: distinct Redis keys, A's fence is
  rejected for B, `withTenant(A)` can neither read, claim nor write B, no B event appears, and the roles stay restricted.

**Deadlines, recovery and notification compatibility (delivered):**

- `null_and_expired_deadlines_keep_2a_semantics` — a null stored or recomputed deadline never expires, an expired due row
  is cancelled as `PAST_DEADLINE`, equality obeys the existing `< now` rule, and a deadline crossed while the claim waits on
  the customer lock is decided by the post-lock Clock, with no extension and no resend.
- `lost_scheduler_recovers_without_new_visit` — only the test company's scheduler and state are removed, the complete
  authorized fixture inventory is given to `ensureRegistered`, and no new visit arrives: both companies are registered, the
  state is fresh, and the eligible claims recover. The production inventory and the runbook entry stay 59b-2c's release gate.
- `default_registry_acknowledges_failed_rating_without_delivery` — the real full notification module with its default
  registry (staffOtp only) and a valid 2a payload: the attempt is `FAILED` with `CONFIG_INVALID`, a consumption receipt
  exists and the dispatcher acknowledges the event, with no `PENDING` or `SENDING` attempt, no authorized-send event and
  no outbound call.
- `inapp_only_retries_rating_without_delivery` — the real in-app-only module with the same payload: the handler fails with
  `NOTIFICATIONS_LIVE_REQUIRES_PR6`, the receipt and the attempt are rolled back, and the dispatcher retries and then parks
  the source event. No outbound call.
- `installing_sender_does_not_replay_consumed_claim` — after the full-module failure the same event is redelivered with a
  test rating registry that has a sender: the consumption and attempt dedupe prevent any authorization, the request stays
  `SENDING`, and nothing is reset or resent.

**Delivered earlier in the slice:** `trigger_preserves_running_progress`, `registration_backoff_follows_pp97` and
`new_visit_registers_without_discovery` (the processor's registration behaviour); and
`runtime_stays_dormant_with_valid_token_settings` (the shipped composition stays dormant with valid
token settings and requests enabled).

**Dormancy of the shipped composition (§7).** `main.ts` installs the closed rating-claims lifecycle:
`deliver` delegates directly to `next`, `ready` and `close` are no-ops and `eventTypes` is empty, so no rating Queue,
Worker, state adapter or token codec is constructed at startup. The existing `createRatingSchedulingConsumer` stays
registered: it stores `SCHEDULED` requests and never claims them. No environment flag opens the scheduler, and the active
factory is wired only by 59b-3's reviewed activation change, after 60-1, 60-2, 61-1 and 2c's recovery prerequisites.
Deploying a closed build does not stop a candidate worker that is already running.

**Notification compatibility (§7).** The generic notification consumer already subscribes to `RatingRequestReady`. With the
full module's default registry a valid rating payload records a terminal `FAILED`/`CONFIG_INVALID` attempt plus a
consumption receipt, and the event can be acknowledged and published; the request is already `SENDING` and the event is not
a pending replay buffer. With the in-app-only wiring the authorization throws `NOTIFICATIONS_LIVE_REQUIRES_PR6`, the
transaction rolls back, and the dispatcher retries and parks the source. Neither configuration guarantees an automatic send
once 59b-3 is installed, and nothing here resets a `SENDING` request, reopens a terminal attempt, alters dispatcher
metadata or enables a template or a channel. If the inventory of the live images turns up historical pre-activation
`SENDING`, `FAILED` or parked cases, they are handed to the owner as a business question: whether those opportunities may
remain unsent, or whether a separately specified recovery policy is needed inside the existing at-most-once, no-resend rule.

### Story B3 — The page, submit and opt-out (rows 58 and 60, P1)

- **RT-15** (R5, ADR-0011 §6 "Tampered") altered random byte, altered prefix alone, malformed or non-canonical
  encodings, truncated or extra parts → the one generic unavailable view; no rating, no preference change, no business
  name.
- **RT-16** (ADR-0011 §6 "Replayed") repeated submit, lost-response retry, two concurrent submits, rollback during the
  rating/outbox insert: one committed rating, consumption and event; a view never consumes.
- **RT-17** (ADR-0011 §6 "Expired") just before, exactly at and after 7 days, for view, submit and opt-out; a consumed
  token opts out just before expiry and not after; nothing refreshes the life.
- **RT-17b** **Not built in this phase** (RT-Q10, Abu Salem 2026-10-22, replacing Waleed's PP-18.19): there is no way for
  reception or a manager to turn a customer's rating messages back on; whoever opted out (the page's opt-out or a WhatsApp
  STOP, ADR-0013) stays opted out. The restore design that was drafted for PP-18.19 (the audit row
  `customer.rating_messages_restored`, the new permission, the company-wide `opted_out_at` question of issue #452) is kept
  only as history in the owner-questions file and is asked again if the owners ever want a restore.
- **RT-18** (ADR-0011 §6 "Cross-tenant") A's token with B's prefix, foreign ids in the body, a signed-in admin of
  another company, equal random parts in A and B: every capability stays on the full hash's own row.
- **RT-19** (ADR-0011 §6 "Opt-out") before and after rating, duplicate POST keeps the first time, a customer shared
  by two businesses, global STOP suppression unchanged; the page/token flow never re-subscribes (restoring is only the
  staff action of RT-17b).
- **RT-20** (ADR-0011 §6 "Privacy/admission") the view DTO is exactly `{ business_name, state }`, `state` ∈ `open` / `submitted`; the rendered page shows only
  that and the form, ar/en, RTL; `no-store`, `no-referrer`; 30 requests/IP/minute across the three routes and all
  prefixes before lookup; bilingual 429 with `Retry-After`; a spoofed forwarded header is ignored.
- **RT-21** (ADR-0011 §6 "Comments") empty, absent and 1,000-character comments accepted; 1,001 (Unicode) rejected;
  a comment containing a link (URL, `www.`, a bare domain) or an image is **rejected on the server** with
  `RATING_INPUT_INVALID` (ADR-0011 §4); accepted text with markup characters is stored as text and rendered
  escaped, never as HTML, Markdown or a link; every invalid input leaves the token unconsumed.

### Story B4 — Low rating and averages (row 61, P1/P2)

- **RT-22** A 2-star rating with the alert on emits `LowRatingReceived` with recipients and channels from the rule,
  one event per nonempty group in each template partition (FR-B13). The default `LOW_RATING` rule of row 62 is
  RT-Q8's: on, in-app, the four managers in the visit branch's scope.
  A 3-star rating appends no `LowRatingSubmitted`. With the alert off, a 2-star rating still appends `LowRatingSubmitted`
  and the worker records a terminal zero-recipient decision (BR-B5) without emitting `LowRatingReceived`.
- **RT-23** RT-Q9 (decided): stars, branch, date, performers' first names, the customer's name and last 3 phone digits; the
  comment only in the in-app notice, WhatsApp/email carry «فيه تقييم منخفض، افتح PosPay» only; never the phone beyond the last 3 digits (S-12), never the token.
- **RT-24** Both snapshotted performers get the rating; سارة's average is the mean of her attributed ratings in the
  current calendar month (RT-Q6a, Abu Salem), shown with the number of ratings beside it; an employee with no rating in that month sees «لسه مفيش تقييمات»; one rating is enough to show it.
- **RT-25** The staff app shows her average and count only (S-9, S-11); the admin list shows comments only to the owner and
  the general, business and branch managers holding the ratings-read permission in their scope, which is every holder
  (FR-B15, RT-Q7, RT-Q7b); staff-app and public reads never return a comment.

### Story B5 — Alert rules (row 62, P1)

- **RT-26** Every kind of §B.4's table can be switched off alone, and all can be switched off by the master switch (SPEC §12).
  A disabled kind sends nothing. Periodic alerts record suppression (D-B15, RT-27b), and low ratings record a terminal
  zero-recipient decision (BR-B5).
- **RT-26b** Branch override (AL-Q2): السالمية's `SHIFT_NOT_CLOCKED_IN` overridden to 10 minutes → السالمية's shifts alert
  at 10, حولي's at the business's 20; deleting the override → السالمية back to 20; document expiry (no branch) always
  uses the business rule; the master switch off stops both branches.
- **RT-27** Changing a rule's recipients or delay changes the next emission only (D-B15); the not-clocked-in job, the
  break job, the four orders bells and the low-rating emitter all read the rule, and `interimNotClockedInRule` and
  `interimBreakNotReturnedRule` are deleted.
- **RT-27b** Off-then-on for a periodic alert: a shift becomes overdue while `SHIFT_NOT_CLOCKED_IN` (or the master
  switch) is off → a ledger row with `suppressed_at` and no notification; the rule turns on before the shift ends →
  the next job run emits nothing for that shift; a new overdue shift after that is emitted. Same for break not returned: a `NOT_RETURNED` row suppressed while its rule was off converts into the other-branch notice only if her first valid return is at another branch while `SHIFT_BREAK_RETURNED_OTHER_BRANCH` (and the master switch) is on; if that return happens while it is off the row is closed and turning it on later emits nothing (no back-fill); it never becomes a not-returned notice.
- **RT-28** Document expiry: notices with `recipients_attached_at IS NULL` still current and in their window get one
  recipient-bearing event, only for holders of `read:files:business` (S-18, spec 033); with roles on the rule, only the role candidates who hold it (D-B13, #489). A notice found while the kind or the master switch is off, or with no holder, writes its ledger row with the marker `NULL` and no outbox row (#457), and gets its one event if the rule turns on while the document is still current and in its window (the D-B15 exception). The job's first emission and this attachment are one path: a new notice with recipients is attached in the same transaction (62-2d).
- **RT-29** A caller without the alert-rules permission for the whole business (AL-Q1, Abu Salem; a holder of `manage:settings:business` alone included), including one whose grant covers a
  single branch writing that branch's override (D-B13), a device, another business → uniform 403; every change audited
  with before/after.

## B.3 Requirements

- **FR-B01** Tables of D-B1 (§B.4 Schema), with RLS and negative tests in 58-1.
- **FR-B02** Worker customers consumers (D-B2): one row per `(company, business, customer, business_date)`, the
  `UNIQUE` of SPEC §4, where `business_date` is the branch-local day of D-B3. Each delivery derives that day from the
  event's `branch_id` and `occurred_at` before anything else, then locks that row (insert-or-lock), reads `DaySessionsPort` for the day (FR-B06) and the
  latest session's branch hours (`BranchScheduleHoursPort`, D-B3) in the same transaction and recomputes branch, `due_at` and deadline from the latest active session; no active line →
  `NO_ACTIVE_LINE`. A SENDING, SENT or terminal row is never changed. No per-line revision is stored: the read state
  is authoritative, so delivery order does not matter. Tests: reordered deliveries of two revisions of one line, a
  cancel of the latest session making an earlier one latest again, a replayed event, and a consumer integration test
  for the 23:30 visit whose orders `business_date` is the next day (the row is keyed on the branch-local day). A business
  whose rating-request switch is off (D-B16) gets no row (RT-07, only while RT-Q3 keeps the switch).
- **FR-B02b** **Bootstrap = an orders-owned paged authoritative reader** (ADR-0041 §6's second option; retained-event
  replay is rejected because it depends on outbox retention and on a dispatcher-facade path this slice does not need).
  Order: the 59-1 consumers are deployed on every replica first, so every event published after that is consumed live;
  then an operator job runs per company. `DaySessionsPort.sessionsSince(tx, companyId, range, afterSessionId, limit)`
  pages `{ session_id, business_id, customer_id, branch_id, occurred_at }` of all sessions in the frozen range,
  `occurred_at >= cutoff`, keyset on the UUID v7 `session_id`, `limit` ≤ 200, with `countSince(tx, companyId, range)`
  for coverage. Cancelled sessions remain in both the pages and the count so concurrent cancellation cannot change
  the covered population; the scheduling use case still derives eligibility from active lines and never rates a
  cancelled visit. `expected` and `alreadyDone` are counted before processing the first page. A final population
  recount must also match the frozen `expected`, so a late commit behind the page cursor cannot certify completion.
  **The range is frozen before the first page:** the job reads a watermark once, the highest `session_id`
  and its own start instant `T0`, and both reads take the same `range = { cutoff, maxSessionId, recordedAtOrBefore: T0 }`
  (`session_id <= maxSessionId` and `recorded_at <= T0`). A session outside it, recorded after the job started
  (including one synced later with an older offline UUID v7), is left to the live consumer, already running. The cutoff is the job's start minus 48 hours (every deadline still ahead lies inside it). **The same
  48 hours bound deadline-free sessions** (a branch with no opening hours, S-2, has `send_deadline NULL`): a
  deadline-free session older than the cutoff is deliberately not rated, the bootstrap's equivalent of RT-08's «no
  historical ratings», and is outside `countSince` by construction; one inside the window is scheduled like a live
  delivery (its `due_at` already past, so it is claimed on the next run). This bound applies to the bootstrap only;
  live scheduling is unchanged. Each page
  row goes through **the same code path as a live delivery** (derive the day, insert-or-lock, read `DaySessionsPort`,
  recompute; a past deadline → `CANCELLED` with `PAST_DEADLINE`, never sent, RT-08), so live and bootstrap converge on one row by
  construction. The job takes an explicit company, cutoff and UUID checkpoint, prints the checkpoint after each page
  and the processed count at the end; the runbook compares it with `countSince` and a mismatch stops the rollout
  (ADR-0041 §6 runbook count/checkpoint). Tests: paging across pages and a restart from a checkpoint, coverage count
  equal, a session committed while the job pages is outside the range, consumed live, and the count still matches, a no-hours branch with sessions 47 h and 49 h before the job (the first scheduled, the second no row and not
  counted), and the **consumer-start/live-write race**: a session recorded and its event consumed while the bootstrap
  pages the same customer/day, in both commit orders, gives one row with the latest `due_at`.
- **FR-B03** `ratingSchedule` pure function (D-B3) and its unit tests: 1 h after, capped by closing, deadline +30 min,
  no hours → no deadline, timezone boundaries, RT-Q4's last close and overnight start day.
- **FR-B04** Per-company claim scheduler (D-B4) every minute, keyset pages over the scheduled rows — **not built in 59b-2a**; the scheduler and its continuation cursor land with 59b-2b/59b-2c, and the claim core of 59b-2a merges dormant. **Landed in 59b-2b:** the per-minute scheduler walks a Redis-fenced continuation cursor — an ascending id sweep over the `SCHEDULED` rows only, read through the partial index `rating_requests_scheduled_id_idx` (PP-109.1), with a captured upper bound `H`, plus a bounded retry lane of at most `RETRY_VISITS = 25` — with F75 + R25 ≤ 100 visited rows per turn (ADR-0010's 59b-2b addendum).
- **FR-B05** Claim transaction (D-B5) with the lock order customer → request, Clock sampled after the locks.
- **FR-B06** `DaySessionsPort.activeLines(tx, companyId, businessId, customerId, fromInstant, toInstant)` → active lines of
  the customer's sessions in that business whose `occurred_at` is in the window, with performers, branch, the session's
  `occurred_at`, `recorded_at` (for RT-Q5's `isLateEntry`, RT-05) and `business_timezone`. Orders does not know branch zones, so the caller passes the widest window any
  zone and an overnight tail can map to the day (`[day 00:00 at UTC+14, day+1 24:00 at UTC−12)`) and the pure
  `customers/domain` function `sessionsOfDay(sessions, placeByBranch, day)` keeps only the sessions whose `requestDayOf`
  is the day (D-B3, overnight ownership per RT-Q4) and that are not `isLateEntry` (RT-05), each branch's zone and hours read through
  `BranchScheduleHoursPort` once per distinct branch; unit tests cover the two-branch midnight case (used by the 59-1 consumer and the claim), in orders' public reader, bound by injected callback (module-map §3 note, ADR-0041).
- **FR-B07** `PerformerNamePort.firstNames(tx, companyId, employeeIds)` (staff) → ar/en first names, display-safe (the
  ADR-0037 §4 name rules).
- **FR-B08** `RatingRequestReady` per D-B6; template `rating_request` (ar/en, RT-Q2) with an opt-out line (D-41);
  the link built in sender memory by the RT-Q1 codec (Abu Salem's design, D-B7).
- **FR-B09** SENT tracking per D-B8.
- **FR-B10** Opt-out (row 58): `POST /v1/ratings/opt-out` per ADR-0011 §3: same full hash, `expires_at > now`,
  `consumed_at` not required, lock the customer row, keep the first `opted_out_at`, audit `customer.rating_opted_out`
  (no phone).
- **FR-B11** View and submit (row 60) per D-B9/D-B10 and ADR-0011 §2/§4; the view's `state` is `submitted` once the
  token is consumed (never the rating or comment).
- **FR-B12** Rate limiter per D-B11; error `TOO_MANY_REQUESTS` (existing) with the generic rating copy and
  `Retry-After`.
- **FR-B13** `LowRatingSubmitted` (API customers ⇒ worker customers, ADR-0010 addendum A-2) appended by the submit
  transaction on stars ≤ 2; the worker `customers` consumer composes and emits `LowRatingReceived` (worker customers ⇒
  notifications) with recipients and channels from `AlertRulePort` (kind `LOW_RATING`), its role selectors resolved
  through `identity.branchManagerRecipients` and each recipient's comment access through `identity.ratingCommentReaders`
  (BR-B4), groups of at most 100 recipients per template partition (ADR-0037 §5); two template keys `low_rating` and
  `low_rating_with_comment` (ar/en, RT-Q9 — the comment only in the second key).
- **FR-B14** `GET /v1/staff/me/rating-summary` → a discriminated body: `{ visibility: 'HIDDEN' }` while `rating_average`
  is not allowed, otherwise `{ visibility: 'VISIBLE', average, count }` in the RT-Q6 window (the current calendar month),
  with `read:ratings:own`. The own-scope authorization (live employee, active membership, the `customers` feature and
  `read:ratings:own`) runs **before** the `rating_average` staff column toggle: the authorized caller with a disabled
  column gets `200 { visibility: 'HIDDEN' }` and no rating row is read. For `count > 0`, `average` is a string with
  exactly one decimal digit (for example, `"4.5"`), rounded half up in SQL. For `count = 0`, `average` is `null` (T5/T6).
- **FR-B15** Admin ratings read, guarded by the new ratings-read permission «قراءة التقييمات» (RT-Q7, Abu Salem 2026-10-22:
  proposed code `read:ratings:branch`; owner, general manager, business manager and branch manager by default, each in
  their scope). **Grant rule (enforced):** the permission can be granted only to a membership whose role is owner, general
  manager, business manager or branch manager; the permission grant use case refuses an `ALLOW` override of this code for
  any other membership with `PERMISSION_ROLE_NOT_ELIGIBLE` → 422 and writes nothing (`DENY` and `REVOKE` are not refused;
  built in 61-1b, T4), and the ratings read also checks the caller's **current** role, so a role changed after a grant
  cannot leak comments. **Comments:** only the owner and the general, business and branch managers read them in their scope
  (RT-Q7b), which is every holder; this keeps ADR-0011's owner/manager-only rule and withdraws the §8 amendment; staff-app,
  public and cross-tenant reads never return a comment. Tests: granting `read:ratings:branch` to a non-manager membership
  (a cashier, reception) is refused and nothing is written; a branch manager in scope gets stars, date, branch, performers and
  the comment; a caller without the permission → 403. `GET /v1/businesses/:businessId/ratings?branch_id&from&to&employee_id&cursor`
  → the ratings list (stars, date, branch, performers, comment) as a keyset page; per-employee averages are their own route
  `GET /v1/businesses/:businessId/ratings/averages` filtered by `branch_id`, `from`, `to`, `employee_id` or `month`
  (T7, 61-2c) — `cursor` and `limit` belong to the paginated ratings list only and the averages route takes neither;
  `queries/` with `EXPLAIN`. An explicit range on the averages route needs **both** `from` and `to` and spans at most
  **366 days**; a wider range or a one-sided (open-ended) range is refused with `422 RATING_RANGE_TOO_WIDE` (PP-278,
  owner decision 2026-11-26). The `month` window and the default current calendar month keep working unchanged, and the
  cursor-paginated ratings list keeps its open-ended and long ranges.
- **FR-B16** Alert rules (row 62): `GET/PUT /v1/businesses/:businessId/alert-rules` (business rules),
  `GET/PUT/DELETE /v1/businesses/:businessId/branches/:branchId/alert-rules` (a branch's overrides; `DELETE` of a kind
  returns the branch to the business rule, AL-Q2) and `PUT /v1/businesses/:businessId/alert-rules/master`; idempotent,
  audited, all guarded by the alert-rules permission on the business (AL-Q1, Abu Salem, D-B13); validated per kind (delay/lead
  ranges, allowed recipient roles, `IN_APP` only until row 62b, AL-Q6). Concurrency (as built in 62-1, PR #467): every
  view shows, per kind, the `rule_id` and `revision` stored at that scope (both `null` when none is stored); a `PUT`
  carries `expected_rule_id` and `expected_revision` per kind, and a branch `DELETE` carries both in the query. Any
  mismatch is `409 ALERT_RULE_REVISION_CONFLICT` and writes nothing. The `rule_id` makes a request read before a
  delete-and-recreate stale even when the new row's `revision` matches. A `PUT` returns the state it wrote, from the same
  transaction.
- **FR-B17** `AlertRulesPort` read in the worker (staff, orders) and the staff API (attendance changes, 62-2b), and, since ADR-0010 addendum A-2, worker `customers`'
  `AlertRulePort` (the API customers read of A-1 is withdrawn unbuilt) per D-B13/D-B14; every interim rule
  is replaced: `interimNotClockedInRule` (ADR-0037 §3), `interimBreakNotReturnedRule` (spec 041, both in
  `apps/worker/src/modules/staff/domain/`), the late-session,
  price-edit, cancel and performers bells (ADR-0041 35b-2, ADR-0044 and addenda), `AttendanceExceptionRaised`
  (no recipients until now, ADR-0032), `DocumentExpiring` (spec 033 contract), and the row 28c lead time, and the API staff emitters of `AttendanceChangeRequested` / `AttendanceChangeDecided` (ADR-0040, sub-PR 62-2b).
- **FR-B18** Public page (row 60, hosted in a rating-only copy of `apps/menu` on its own address, RT-Q11): business name, five stars, optional comment, submit, opt-out,
  completion and unavailable states; generated client hooks, i18n, RTL; the token read from the fragment and sent in
  the header; nothing stored in the browser.

## B.4 Slice design

### Business rules

- **BR-B1** A rating request is one per customer per business per day, and is sent at most once (S-2, S-5).
- **BR-B2** Who is rated is fixed at the claim and never changes afterwards (S-4).
- **BR-B3** A rating never moves money (D-14).
- **BR-B4** A comment is read only by the owner and the general, business and branch managers who hold the ratings-read
  permission in the visit branch's scope (FR-B15, RT-Q7b, Abu Salem). So the `LOW_RATING` in-app notice carries the comment (RT-Q9) only for a recipient who is
  one of those and holds that permission in that scope, checked at emission — the worker's decision instant
  (`decidedAt`, ADR-0010 addendum A-2, M2): a permission revoked between the rating and the decision is honoured, one
  granted in between is honoured too, and a revoke committing after the decision's snapshot does not retract a stored
  notice; a recipient with a DENY on it gets the same notice without the comment.
- **BR-B5** A switched-off alert sends nothing. Periodic alerts record the `suppressed_at` ledger row (D-B15, RT-27b).
  The low-rating worker records a terminal zero-recipient decision in `low_rating_notices` when the rule snapshot —
  the `LOW_RATING` rule and the master switch `alerts_enabled` read in one statement, before `decidedAt` — is off or
  has no `IN_APP` channel (ADR-0010 addendum A-2, M2, 61-1h). A rule or master-switch change committed after that
  snapshot does not flip the decision, and replay preserves it without emitting a notice.

### Schema

| Table | Change | Notes |
|---|---|---|
| `rating_requests` (new) | `company_id`, `id`, `business_id`, `customer_id`, `business_date`, `branch_id`, `due_at`, `send_deadline NULL`, `status`, `cancel_reason NULL`, `token_hash bytea NULL` (32 bytes), `token_key_version smallint NULL` (the key version used at the claim, D-B7), `expires_at NULL`, `claimed_at NULL`, `ready_event_id uuid NULL` (D-B8), `sent_at NULL`, `consumed_at NULL`, `created_at`, `updated_at` | `UNIQUE (company_id, business_id, customer_id, business_date)` (SPEC §4); `UNIQUE (company_id, ready_event_id)` where not null; `UNIQUE (company_id, token_hash)` where not null (ADR-0011 §1); `CHECK`s on status/reason pairs and on token/key-version/expiry together (`token_hash` and `token_key_version` are set together); partial index `(company_id, due_at) WHERE status = 'SCHEDULED'` for the claim page; column `UPDATE` grants only |
| `rating_performers` (new) | `company_id`, `id`, `request_id`, `employee_id` | the claim snapshot; `UNIQUE (company_id, request_id, employee_id)`; insert-only |
| `ratings` (new) | `company_id`, `id`, `request_id`, `business_id`, `branch_id`, `stars smallint`, `comment text NULL`, `submitted_at` | `UNIQUE (company_id, request_id)` (ADR-0011 §2); `CHECK (stars BETWEEN 1 AND 5)`, comment ≤ 1,000 characters; insert-only |
| `rating_attributions` (new) | `company_id`, `id`, `rating_id`, `employee_id`, `business_id`, `branch_id`, `stars`, `submitted_at` | one row per snapshotted performer; index `(company_id, employee_id, submitted_at)` for averages; insert-only |
| `alert_rules` (new, row 62) | `company_id`, `id`, `business_id`, `branch_id uuid NULL` (`NULL` = the business rule, otherwise that branch's override, AL-Q2), `kind`, `enabled`, `recipient_roles text[]` (AL-Q3: roles; the kind's fixed `PERMISSION_HOLDERS` / `CONTEXT` selectors come from the code defaults table, D-B13), `channels text[]` (`IN_APP` only in row 62; row 62b adds `WHATSAPP` and `EMAIL`, AL-Q6), `delay_minutes NULL`, `lead_minutes NULL`, `updated_by`, `updated_at`, `revision` | `UNIQUE (company_id, business_id, kind) WHERE branch_id IS NULL` and `UNIQUE (company_id, branch_id, kind) WHERE branch_id IS NOT NULL`; the branch must belong to `business_id` (composite FK to `branches`); `CHECK`s per kind (`DOCUMENT_EXPIRING`: `lead_minutes IS NULL`, its lead is the type's `alert_days`); FORCE RLS |
| `business_settings` | add `alerts_enabled boolean NULL` (the master switch, per business, D-B13) | `NULL` = on |
| `rating_settings` (new, row 59-2; RT-Q3 decided) | `company_id`, `id`, `business_id`, `requests_enabled boolean NULL`, `updated_by`, `updated_at`, `revision` | `UNIQUE (company_id, business_id)`; `NULL` = the RT-Q3 default (D-B16); FORCE RLS |

`customers.opted_out_at` already exists (`packages/db/schema/customers.ts`). Every new table gets restricted-role
read/write/re-home/FK negative tests and pooled-context leak tests (ADR-0011 §6).

### Events and module map

| Event | From ⇒ to | Status |
|---|---|---|
| `ServiceSessionRecorded`, `ServiceSessionLinesAdded`, `ServiceLineChanged` | orders ⇒ customers (worker) | listed in module-map §4; consumer added in 59-1 |
| `RatingRequestReady` | customers ⇒ notifications | listed (ADR-0010); payload per D-B6 fixed in 59b-2 |
| `LowRatingSubmitted` | customers API ⇒ worker customers | **new row** (ADR-0010 addendum A-2, 61-1a); appended by the submit transaction on stars ≤ 2 (D-B9, 61-1i), consumed by `request-low-rating-notice` (61-1h) |
| `LowRatingReceived` | worker customers ⇒ notifications | listed; the emitter moved from the API module to worker customers (A-2); payload and recipients in 61-1h |
| `NotificationDelivered` (source `rating_request`) | notifications ⇒ customers | **new row** (D-B8), ADR-0010 addendum in 59b-3 |

Ports: `DaySessionsPort`, `PerformerNamePort`, `AlertRulesPort`, `StaffColumnsPort` — approved in ADR-0010 for
customers, staff and commissions; orders' `StaffColumnsPort`, worker orders' `AlertRulesPort` and worker customers'
`BranchScheduleHoursPort` were approved by the A-0 addendum. The low-rating reads are worker-owned per the A-2
addendum (61-1a): `AlertRulePort`, `LowRatingRecipientsPort` and `LowRatingPlacePort` in worker `customers` over
`settings.alertRule`, `identity.branchManagerRecipients`, the new `identity.ratingCommentReaders`, `tenancy.branchPlace`
and `tenancy.companyOpen`. A-1's API ports (`RatingAlertRecipientsPort`, the API `PerformerNamePort`,
`LowRatingNoticePlacePort`) are withdrawn unbuilt by A-2; `customers → identity` stays for the worker reader and
61-2's API access readers (`OwnRatingsAccessPort`, `RatingsReadAccessPort`, declared in A-2, built in 61-2a/61-2b).
Adapter edges are added to module-map §2/§3 when first used.

### Alert kinds and their defaults (AL-Q5, approved PP-18.25)

| Kind | Event | Proposed default (until the owner changes it) | Source of the default |
|---|---|---|---|
| `SHIFT_NOT_CLOCKED_IN` | `ShiftNotClockedIn` | on · 20 min · four scoped manager roles · in-app; **plus the absent employee herself by push, fixed** (like `SHIFT_ENDS_SOON`: not a selectable channel and not in `channels`; the screen shows «إشعار على الموبايل للموظفة» read-only; sent only once row 28b is merged; it follows this kind's `enabled` toggle and the master switch, so switching the kind off stops the managers' notice and her push together) | D-47, NC-Q1/Q2/Q3/Q4, row 28b |
| `SHIFT_BREAK_NOT_RETURNED` | `ShiftBreakNotReturned` | on · as `interimBreakNotReturnedRule` today · same roles · in-app | spec 041 BW-Q5 |
| `SHIFT_BREAK_RETURNED_OTHER_BRANCH` | `ShiftBreakNotReturned` with `notice_kind = 'break_returned_other_branch'` | on · the branch's managers · in-app | row 16b-3 (BW-Q10) |
| `SHIFT_ENDS_SOON` (employee) | row 28c event | on · 30 min before shift end · the employee · **push, fixed** (not a selectable channel: the rule row holds only `enabled` and `lead_minutes`; its `channels` is empty and the screen shows «إشعار على الموبايل» read-only, so the SPEC §4 channel set WHATSAPP/EMAIL/IN_APP is unchanged) | NC-Q1 answer, row 28c, 28b |
| `ATTENDANCE_EXCEPTION` | `AttendanceExceptionRaised` | on · four scoped manager roles · in-app | AL-Q5 (PP-18.25) |
| `DOCUMENT_EXPIRING` | `DocumentExpiring` | on · the type's `alert_days` (30 days by default, editable per document type, D-39) — the lead is **not** a rule field: `lead_minutes` stays `NULL` for this kind and the alerts screen shows the window read-only with a link to the document-types screen, because spec 033's PR 62 contract selects and attaches by that same window · holders of `read:files:business` · in-app | D-39, OD-Q3 |
| `LATE_SERVICE_SESSION` | `LateServiceSessionNoticeRequested` | on · four scoped manager roles · in-app | SS-Q11, ADR-0041 |
| `SERVICE_LINE_EDITED` / `_CANCELLED` / `_PERFORMERS_CHANGED` | the three orders notice events | on · four scoped manager roles, the actor included · in-app | ED-Q6, spec 054, PF-Q4 |
| `ATTENDANCE_CHANGE_REQUESTED` / `_DECIDED` | ADR-0040 events | on · holders of `decide:attendance-change:company` / the requester · in-app | ADR-0040 |
| `LOW_RATING` | `LowRatingReceived` | on · the four managers in the visit branch's scope · in-app (RT-Q8) — joins the rules with 61-1 | RT-Q8 |
| `STATEMENT_AWAITING_REVIEW` / `_APPROVAL` | rows 52/53, reminders 56b | on · holders of `review:commissions:business` / the owner · in-app · the owner's reminders on the 3rd and 5th | SPEC §6, D-54 |

### Permissions

- `read:ratings:own` (Part A D-A4).
- The admin ratings read: a new permission «قراءة التقييمات», proposed `read:ratings:branch` (RT-Q7, Abu Salem): owner, general manager,
  business manager and branch manager by default, each in their scope, grantable only to a membership whose role is one of those four (refused by the grant use case, 61-1b; the permission rows seed in 61-1c); comments for every holder, i.e. only the owner and the three managers (RT-Q7b, FR-B15, BR-B4).
- The alert rules, their branch overrides and the master switch: a new permission «إدارة التنبيهات», proposed `manage:alert-rules:business`
  (AL-Q1, AL-Q2, Abu Salem; owner, general manager and business manager by default, grantable; built by issue #495).
- The rating-request switch: its own permission «إدارة رسايل التقييم», `manage:rating-requests:business` (RT-Q13, Abu Salem; the owner only at first, grantable).
- New codes go in the access catalog, the role defaults and a seeding migration like the other new permissions, never held by a device.
- The public routes carry `@Public()` plus the token capability check; they pass route-access coverage (ADR-0011 §6).

### Error codes

- `RATING_LINK_UNAVAILABLE` 404 — «الرابط ده مش متاح.» / "This link is not available." — one answer for malformed,
  unknown, tampered, expired, consumed (on submit) and cross-tenant (ADR-0011 §1). Final copy per RT-Q2.
- `RATING_INPUT_INVALID` 422 — stars or comment invalid; the token stays unconsumed.
- `RATING_RANGE_TOO_WIDE` 422 — an explicit range on `GET /v1/businesses/:businessId/ratings/averages` wider than 366
  days, or one-sided (only `from`, or only `to`); the range rule is enforced in the read, so a malformed or inverted
  range stays `400 VALIDATION_FAILED` (PP-278).
- A body that is not valid JSON never reaches the rating route and answers the API-wide 400 `BAD_REQUEST`; the token stays unconsumed (PP-90.1).
- `ALERT_RULE_INVALID` 422 — a value outside the kind's allowed range, role or channel.
- Reused: `TOO_MANY_REQUESTS` (429), `FORBIDDEN`, `FEATURE_DISABLED` (feature `customers`), `NOT_READY`.

### Public copy (approved as proposed, RT-Q2 / PP-18.10; used by 59b-3 and 60-2 when the track resumes)

- WhatsApp (ar): «أهلاً {{customer_first_name}}، شكراً لزيارتك {{business_name}} النهارده. قيّمي خدمة {{performers}} من هنا:
  {{link}}. لو مش عايزة رسايل تقييم تاني، ابعتي "إيقاف" أو اختاري "مش عايزة رسايل" في نفس الصفحة.»
- WhatsApp (en): "Hi {{customer_first_name}}, thank you for visiting {{business_name}} today. Rate {{performers}}'s
  service here: {{link}}. To stop rating messages, reply "STOP" or choose "No more messages" on the same page."
- Page: «قيّمي زيارتك لـ {{business_name}}» · «اكتبي ملاحظتك (اختياري)» · «ابعتي التقييم» · «مش عايزة رسايل تقييم تاني» ·
  done: «شكراً، وصلنا تقييمك» · opt-out done: «تمام، مش هنبعتلك رسايل تقييم تاني» · unavailable: «الرابط ده مش متاح.»
  (en mirrors each line).

The message uses the customer's stored name only as a greeting inside her own WhatsApp; the page never shows it
(ADR-0011 §4). If the owner prefers no name in the message, only the template changes.

## B.5 Delivery — sub-PRs (at most three subtasks each)

| PR | Result | Subtasks | Blocked on | Size |
|---|---|---|---|---|
| **58-1** | Rating storage | 1. Migration: the four tables of D-B1, RLS, grants, indexes (not `rating_settings` and not the `REQUESTS_OFF` reason: both wait for RT-Q3 in 59-2). 2. Contracts (statuses, reasons, DTOs). 3. RLS/privilege negative tests | this spec merged | 280–400 |
| **58-2** | Opt-out API + public-route base | 1. Token parser and hash (pure), per-IP limiter (D-B11). 2. `opt-out` use case + `@Public()` route + audit. 3. Tests RT-17 (opt-out part), RT-19, RT-20 (limits) | 58-1 | 300–420 |
| **58-3** | Restore rating messages — **NOT BUILT in this phase (RT-Q10, Abu Salem 2026-10-22: no restore; an opt-out stays)** | (the dropped design, kept for history:) 1. ADR-0011 addendum (a staff restore is a separate audited capability; the token flow still never re-subscribes; WhatsApp STOP is never reversed, ADR-0013) + a new permission granted by default to reception and the four manager roles (RT-Q10). 2. `restore-rating-messages` use case + route (idempotent, audited `customer.rating_messages_restored` with actor and time) + the button on the customer screen with the STOP note. 3. Tests RT-17b + UI test (restored state and the STOP note visible) | — (not built; RT-17b) | 220–320 |
| **59-1** | Scheduling | 1. `ratingSchedule` pure function + unit tests; `DaySessionsPort` reader in orders + worker root callback (FR-B06); `BranchScheduleHoursPort` in worker customers with its `persistence/` adapter, bound at the root, over the worker tenancy `branchScheduleHours` reader and its `reads` line (D-B3, ADR-0010 addendum §3); `requestDayOf` + unit tests. 2. Worker customers module: the three consumers reading `DaySessionsPort` on every delivery (D-B2), insert-or-lock, reopen; bootstrap job + orders `sessionsSince`/`countSince` paged reader + runbook entry (FR-B02b). 3. Tests RT-01…RT-08 (RT-07 scheduling part only, and only if RT-Q3 keeps the switch), RT-01b scheduling part, the FR-B02 reorder/replay tests and the differing-date consumer test | 58-1, 59-2 (or RT-Q3 answered «no switch»), **A-0**; RT-Q3, **RT-Q4** (both decided); RT-Q14 (answered: the 30-minute recording allowance, RT-05) | 360–500 |
| **59-2** | Rating-request switch | 1. Migration `rating_settings` (RLS, grant, negative tests) + the `REQUESTS_OFF` cancel reason in contracts, then `set-rating-requests` use case + `GET/PUT …/rating-settings` routes, audit, the new permission `manage:rating-requests:business` (RT-Q13, Abu Salem: catalog, owner-only default, grantable, seeding migration; D-B16); nothing of this is built if RT-Q3 drops the switch. 2. Admin toggle on the settings page (i18n, RTL). 3. Tests of the switch itself only: persistence (`NULL` default, on/off round trip), audit, uniform 403, UI test (switch state visible); RT-07's scheduling and claim tests live in 59-1 and 59b-2 | 58-1 (RT-Q3, RT-Q13, AL-Q1 decided) | 220–320 |
| **59b-1** | Token codec | 1. ADR (RT-Q1) + codec in its owning package, keys from env only. 2. Worker-root wiring only; the API gets no key (PP-86.2). 3. Unit tests (determinism, domain separation, key ids, derivation by a stored version after a rotation) | this spec merged (RT-Q1 answered by Abu Salem) | 160–260 |
| **59b-2** | Claim | **59b-2a (this slice):** 1. `PerformerNamePort` (the `DaySessionsPort` of 59-1 reused) and the `businessNames` read for the message. 2. The claim use case over one request (D-B5) with its ports, and `RatingRequestReady` with its contracts; the worker module only builds the use case, it never calls it. **59b-2a merges dormant: no runtime call site, no scheduler, no migration.** 3. Tests RT-09…RT-13, RT-14b (claim, rotate, send), RT-01b claim attribution, RT-07 claim part (`REQUESTS_OFF`, only if RT-Q3 keeps the switch). **59b-2b/59b-2c (later slices):** the discovery scheduler (D-B4), the ADR-0038 discovery data step of migration 0194 with its per-company discovery event, the dispatcher-read-only replay of a parked discovery or of a late visit an older worker already acknowledged, and the runbook entry — with the tests that need them (a company whose requests exist before 59b-2 deploys is claimed with no new event, old-worker-acked late-visit recovery reaches SENDING without another visit, parked-discovery replay leaves outbox metadata unchanged, queue-race/retry continuation) | 59-1, 59b-1 | 380–520 |
| **59b-3** | Send | 1. Template `rating_request` ar/en + link rendering in the sender + deadline. 2. SENT tracking (D-B8) + module-map/ADR addendum. 3. Tests RT-04 (send side), RT-14 | 59b-2 (RT-Q2, RT-Q12 decided). May merge with sending disabled; **live activation** (template enabled; and, only if RT-Q3 keeps a switch, the business's switch on through 59-2; with RT-Q3's «no switch» answer the enabled template alone) waits until **60-1, 60-2 and 61-1 are deployed and verified on staging**, so no customer gets a link before the page and submit work, and no rating of two stars or less is submitted before its low-rating alert exists (SC-004; `LowRatingReceived` has no replay path) | 260–380 |
| **60-1** | Submit API | 1. `view` + `submit-rating` use cases (D-B9). 2. Routes + OpenAPI. 3. Tests RT-15…RT-18, RT-21 | 58-2 | 360–480 |
| **60-2** | Public page | 1. The rating-only `apps/menu` app shell (RT-Q11, its ADR), headers, no trackers. 2. Page states ar/en/RTL + opt-out control. 3. UI tests (only business name and form visible; completion; reopening a consumed, unexpired link shows the completion state and the opt-out control, not the form; unavailable) | 60-1; **RT-Q2**, RT-Q11 | 280–420 |
| **61-1a** | Docs: ADR-0010 addendum A-2, module-map rows and this spec's D-B9/FR-B13 wording and the 61-x rows below | Docs only: states the worker composition (§2.1–§2.4), withdraws A-1's API ports unbuilt, keeps `customers → identity`, records M2; no tests, no source change | M1 (PP-207.2) | 140–200 (docs) |
| **61-1b** | Identity grant guard (P1-G) | 1. Pure `ratingsReadGrantFailure` in `identity/domain` + the failure in `permissionEditFailure`; `PERMISSION_ROLE_NOT_ELIGIBLE` → 422 ar/en (T4). 2. Contracts error enum + OpenAPI + i18n catalog. 3. Domain unit tests (every system role × ALLOW/DENY/REVOKE, custom role, other codes untouched). **Inert on merge:** deliberately not in `PERMISSIONS`/`ROLE_DEFAULTS`/`system-role-policy.ts` yet (plan-61-1 §7.2) | — | 160–230 |
| **61-1c** | DB: permission `read:ratings:branch` (P1-S) | 1. One additive migration: the permission + role_permissions for the four system roles, idempotent; i18n names. 2. `system-role-policy.ts` (device-forbidden, delegatable). 3. Catalog/default parity, migration and grant-refusal integration tests | 61-1b **deployed** (M3) + migration lane (M4) | 220–300 |
| **61-1d** | DB + domain: `LOW_RATING` kind + `low_rating_notices` ledger | 1. Kind in domain/contracts/`ALERT_KINDS_SQL` + the RT-Q8 default (not listed in the admin screen yet). 2. Migration: the ledger table (PK `(company_id, id)`, UNIQUE `(company_id, rating_id)`, RLS FORCE, SELECT+INSERT only) + the widened kind CHECK. 3. Domain/integration, RLS-negative, unique-claim and kind-parity tests | M4 (stacked on 61-1c, PP-130) | 320–400 |
| **61-1e** | Wire: the two in-app templates end to end | 1. Contracts: the strict `details` schemas and the two request/response variants (revision 1, transport B of plan-61-1 §3.3). 2. `packages/notifications` templates ar/en + worker store + API inbox typing. 3. Contracts/parity/handler/inbox tests. **Rollout: every API and worker node before any `low_rating*` row can exist** | 61-1a (this PR's spec edit) | 340–420 |
| **61-1f** | Admin: render the two notices | 1. `render-notification.ts` branches (stars, branch, date, performers, masked phone; the comment block only for the with-comment key, RT-23). 2. `inApp.lowRating.*` ar/en. 3. UI tests (visible outcome) | 61-1e | 180–260 |
| **61-1g** | Worker identity: `ratingCommentReaders` | 1. One set-based reader + pure decision (current manager role covering the branch + effective ALLOW, covering DENY from any membership wins, owner protection). 2. Index export. 3. Domain + Postgres integration tests | 61-1c; ADR-0010 addendum A-2 (`61-1a`) | 220–300 |
| **61-1h** | Worker customers: `request-low-rating-notice` consumer | 1. Domain (partition, groups ≤ 100, details composer, name fallbacks) + ports + persistence + use case + `on-low-rating-submitted.handler`. 2. Contracts `LowRatingSubmitted` + module-map `reads` lines. 3. Domain unit + integration tests (RT-22/RT-23, redelivery, cross-tenant, rollback). **Rollout: before 61-1i (consumer before producer)**; the comment mapping follows RT-Q17 (Waleed's answer PP-207.1; Abu Salem's differing pick on the page would change `noticeComment` only) | 61-1a, 61-1d, 61-1e, 61-1g | 380–450 |
| **61-1i** | API customers: emit and list | 1. `isLowRating` + `appendLowRatingSubmitted` in the submit transaction; the `TODO(spec)` at `submit-rating.usecase.ts:65` removed. 2. The alert-rules screen lists `LOW_RATING` + i18n. 3. Unit/integration/UI tests. **Staging verification: measure the two hops once against SC-004** | 61-1h and 61-1f **deployed** | 220–300 |
| **61-2a** | Staff rating summary API | 1. Own-access reader + query + route: the `visibility` union (T5), the month window on `submitted_at` in the business timezone (T10). 2. Contracts + OpenAPI. 3. Shape/`EXPLAIN` + HTTP integration tests. [Delivery plan](61-2a-rating-summary/plan.md). | — (`read:ratings:own` exists); ADR-0010 addendum A-2 (`61-1a`) through its scoped addendum of 2026-11-21, so 61-2a does not wait for the low-rating rollout | 300–380 |
| **61-2b** | Admin ratings list API | 1. `readRatingsReadAccess` + pure decision (current role + effective permission, scope-limited). 2. Keyset list query + route + contracts. 3. Decision/query/HTTP tests (scope filter, 403 paths, role-changed, cross-tenant). An `EXPLAIN`-decided `CONCURRENTLY` index may join this PR's own migration | 61-1c; ADR-0010 addendum A-2 (`61-1a`) (the comment column follows RT-Q17, PP-207.1) | 340–420 |
| **61-2c** | Admin per-employee averages API | 1. Averages query (rounded half up to one decimal in SQL, T6) + route filtered by `branch_id`, `from`, `to`, `employee_id` or `month` and with the default month; `cursor` and `limit` belong to the paginated ratings list only. 2. Contracts + OpenAPI. 3. Shape/`EXPLAIN` + integration tests | 61-2b | 220–300 |
| **61-2d** | Admin ratings screen | 1. Pages/tables (TanStack Table, server pagination), filters, empty and error states, the nav item gated on the list query. 2. i18n ar/en. 3. UI tests (rows, comment, empty state, nav absent on 403) | 61-2b, 61-2c | 320–400 |
| **61-3** | `rating_average` on «شغلي» | 1. `POSTPONED_COLUMNS` loses the code; the columns screen offers it. 2. The work screen's card calls the summary hook; i18n. 3. Settings/admin/POS tests | 61-2a, **57-4** (not merged), 57c-2 | 160–240 |
| **62-1** | Alert-rule storage and port | 1. Migration (`alert_rules` with branch overrides, master switch), defaults table; one new permission, proposed `manage:alert-rules:business` (AL-Q1, Abu Salem; issue #495 moved the route guards and the access check from `manage:settings:business` to it, with the default role grants, the seeding migration and the tests). 2. Settings use cases + routes (business rules, branch overrides, master) + audit; `AlertRulesPort` (api) + worker settings module. 3. Tests RT-26, RT-26b, RT-29 | — (AL-Q1…AL-Q6 answered, PP-18.21…PP-18.26; no longer waits on 61-1: `LOW_RATING` joins the rules with 61-1; channels `IN_APP` only, row 62b widens them, AL-Q6) | 360–480 |
| **62-2** | Staff worker emitters on the rules — part 1 of 2 (the periodic alerts) | 1. The not-clocked-in job (`SHIFT_NOT_CLOCKED_IN`) and the break job (`SHIFT_BREAK_NOT_RETURNED`, `SHIFT_BREAK_RETURNED_OTHER_BRANCH`) read the effective rule through a worker-staff `AlertRulesPort` on the locked employee transaction (delay, recipient roles, on/off, master switch); `interimNotClockedInRule` and `interimBreakNotReturnedRule` deleted; the employee's own not-clocked-in push (NC-Q3) is kept as the kind's fixed push recipient — the job carries her user id as `employeePushUserId` under the same toggle and master switch, and **emits no push** (row 28b-5 emits it, spec 063 / ADR-0052); their ledgers gain `suppressed_at` (migration) and the off path writes it (D-B15). The candidate page now starts one minute after the shift start (the smallest delay a rule may have); the real delay is applied on the locked read, so a branch override of 10 minutes alerts at 10. 2. Tests RT-26, RT-26b, RT-27, RT-27b. | 62-1 | 320–440 |
| **62-2d** | Staff worker emitters on the rules — part 2 of 2 (exceptions and documents) | 1. `AttendanceExceptionRaised` takes recipients and channels from the port (`ATTENDANCE_EXCEPTION`), with a new in-app bell template. 2. `DocumentExpiring`: the one-time recipient-bearing re-emission of spec 033 (`recipients_attached_at IS NULL`), recipients only holders of `read:files:business` (AL-Q7, S-18) through a new worker identity read, with a new in-app bell template. The bell text follows AL-Q8: the document bell gives the document type, the exact expiry date and, once 62-2e has stored it, the document number; the attendance-exception bell gives the employee, the branch and the exact date and time of the open clock-in. The document number never enters a log, an audit entry, an event, the outbox or `safe_parameters` (CLAUDE.md §8): the bell carries the document id, and the in-app renderer reads the number at display time, only for a reader who holds `read:files:business`. 3. Row 28c's lead time when its emitter exists (none exists yet: spec 064 is docs-only, so 62-2d ships no lead-time change). 4. Tests RT-28. **As built (62-2d):** both emitters write no outbox row when the rule resolves to nobody (issue #457, applied to these two worker emitters; the API attendance-change emitter of 62-2b writes no outbox row either once its own rule is closed, and keeps the recipient-free event only for an open rule that resolves to nobody); the exception bell excludes the employee's own user, like the not-clocked-in bell; the document bell carries `document_id` as a template parameter (`textKind: 'id'`) so 62-2e can read the number at display time without a new template revision; deleted employees and inactive document types are skipped (spec 033 MO-Q5's recommendation). Split out of 62-2 by the orchestrator (2026-10-22): both need new bell templates in `packages/contracts`, `packages/i18n`, `packages/notifications` and the admin renderer, and the bell wording was waiting on owner question AL-Q8 (§owner-questions 28), now answered | 62-2, AL-Q8 (answered 2026-10-23), AL-Q8b (decided 2026-10-23) | 320–440 |
| **62-2e** | Document number (AL-Q8) | Optional per AL-Q8c (Waleed and Abu Salem, 2026-10-23; final). 1. An optional `document_number` column on `employee_documents` (expand-only migration, no backfill: existing documents have none), the upload and edit contracts and the admin form field, validated as trimmed text of at most 64 characters. 2. The number is read only under `read:files:business` and never logged, audited by value, or put in an event (CLAUDE.md §8). 3. The 62-2d document bell shows it when present. Tests: RLS negative test unchanged (same table), contract and form tests, the bell with and without a number. **As planned (2026-11-21, `62-2e-document-number/`):** there is no document edit route on `main`, so the number is accepted on record/replace only (DN-Q1 asks about an in-place edit); the record response does not carry the number; the bell reads it through `GET /v1/businesses/:businessId/employee-document-numbers`. | 62-2d (the bell), AL-Q8 | 200–300 |
| **62-2b** | Staff API emitters on the rules | 1. `AttendanceChangeRequested` / `AttendanceChangeDecided` (`apps/api/src/modules/staff/persistence/attendance-change-writes.ts`, ADR-0040) take recipients and channels from `AlertRulesPort` (api, on the same transaction) instead of resolving them inline. 2. The rule's role set maps to today's recipients (holders of `decide:attendance-change:company` / the requester) so the defaults change nothing. 3. Tests: each kind off → no outbox row (#457); master switch off → none; a branch override off → none for its branch only; an open rule that resolves to nobody → the fact event with no `notification_recipients`; defaults → today's recipients (RT-26), including an approver who holds `decide:attendance-change:company` only by a personal ALLOW or a custom role (still a recipient) and one with a DENY (not a recipient), under the `PERMISSION_HOLDERS` selector (D-B13; AL-Q3 decided: roles) | 62-1 | 200–300 |
| **62-2c** | Commissions emitters on the rules | 1. Whichever of rows 52/53 (`STATEMENT_AWAITING_REVIEW` / `_APPROVAL`) and 56b (the owner's reminders) is merged when 62-1 lands: its emitter or reminder scheduler takes recipients and channels from `AlertRulesPort` instead of resolving them inline; one merged after 62-1 consumes the port in its own slice (the §Relates rule), and this sub-PR then only adds its tests. 2. Defaults map to today's recipients (holders of `review:commissions:business` / the owner), so nothing changes until a rule is edited. 3. Tests: each kind off → no recipients; master switch off → none; defaults → today's recipients (RT-26) | 62-1; rows 52/53 or 56b merged; #486 (the statement-kind validator) | 160–260 |
| **62-3** | Orders bells on the rules | 1. Late, edit, cancel, performers bells read the port. 2. Low rating reads the port in 61-1's own slice (the rating track resumes, RT-Q1). 3. Tests | 62-1, **A-0** (AL-Q6 decided) | 260–380 |
| **62-4** | Alert-rules screen | 1. Admin page: one row per kind + master switch, and a branch selector to edit a branch's overrides or reset a kind to the business rule (AL-Q2); it lists only kinds whose emitter already reads `AlertRulesPort`, so no switch is shown that changes nothing (RT-26, SC-005): the staff, attendance-change and orders kinds from the start; the commissions kinds (62-2c) in the sub-PR that moves their emitter onto the port; the discount self-approval kind with spec 057's 057-3b, which registers it; `LOW_RATING` with 61-1. 2. i18n. 3. UI tests (switch states visible; a kind not yet on the port is not listed) | 62-1, 62-2, 62-2b, 62-3 (non-rating part) | 240–340 |
| **62b-0** | Team-alert contact read (AL-Q6) + the operational email templates | 1. `ADR-0003` §3/§6a addendum: the bounded contact-read boundary — the `NOLOGIN` role `pospay_team_contact_reader`, the column-level grants only (no whole-table `SELECT` on `public."user"`), the `withTenant`-only definer `team_alert_recipient_contacts`, and the no-`BYPASSRLS` rule. 2. `ADR-0018` §11 addendum: the emitting-module reader, the exact logging/privacy rule and the closed WhatsApp channel. 3. The delegated `WHATSAPP` notice rule recorded in `owner-questions.ar.md` §62b. 4. The 15 operational team-alert email templates in `packages/notifications` (generic `ar`/`en` copy, zero parameters, zero PII, `RT-Q9`) with their unit tests. **No migration, no contract change, no `openapi.json` change.** | AL-Q6 (PP-18.26); the delegated manager decision of 2026-11-27 05:33 Kuwait | 180–260 |
| **62b-1** | The channel widening (`WHATSAPP` and `EMAIL`) | 1. One expand-only migration change (two migration files per `CLAUDE.md` §10 V3.33, following the `0258`/`0259` precedent: the first widens `alert_rules_channels` as `NOT VALID` and defines the `team_alert_recipient_contacts` SQL definer, its bootstrap role and its exact grants per `ADR-0003` §6a; the second runs `VALIDATE CONSTRAINT alert_rules_channels`). 2. The contracts and the emitters that resolve the contacts through the `AL-Q6` `identity` reader inside their own `withTenant` transaction. 3. The admin channel UI with the unconfigured-WhatsApp note and the visible `CONFIG_INVALID` failure; the WhatsApp send stays closed until the approved Meta template names are configured. | 62b-0 | 320–460 |

Critical path for 59b-3's activation gate («61-1 deployed»): 61-1a ∥ 61-1b → 61-1c → 61-1d ∥ 61-1e ∥ 61-1g → 61-1f ∥
61-1h → 61-1i; rows 61-2 and 61-3 are off it. Rollout order that must hold: 61-1e on every API and worker node before
any `low_rating*` row can exist, and 61-1h before 61-1i (consumer before producer); rollback floors per `plan-61.md` §4.

**File overlap:** 57c-1 and 62-1 both touch `business_settings` and the settings module — one at a time. 59b-3 and 61-1
both add templates in `packages/notifications` — one at a time. 62-3 touches the worker orders consumers of 35b, 35d,
37 and 37b — it waits until no PR of those rows is open. **Design advisors** review 58-1 (public capability storage) and
59b-1 (key custody) before they start.

## 8. Success criteria

- **SC-001** An employee sees her month's work and estimate on her phone in under 5 seconds, and nothing about anyone
  else (0 cross-employee rows in tests and in the pilot).
- **SC-002** 0 duplicate rating messages to one customer for one business and day; 0 messages after `send_deadline`.
- **SC-003** 0 rating pages or API responses showing more than the business name and the form; 0 tokens in logs,
  events or jobs.
- **SC-004** A low rating reaches the configured recipients within 2 minutes of submit when the alert is on.
- **SC-005** Every alert kind can be switched off alone and all at once from one screen, and the switch holds from the
  next event on.
- **SC-006** Ratings never change any commission figure (a test compares the period before and after ratings).

## 9. Assumptions and governing-document amendments

- **Amendment 1 (SPEC §4):** `StaffColumns` must drop `rating_comments` (S-9: ADR-0011 §4/§7 overrides it). The
  orchestrator applies it with this spec or in a docs PR; Part A already follows it.
- **Amendment 2 (ADR-0027):** the own-scope capability list gains the four reads of D-A4 (sub-PR 57-1).
- **Amendment 3 (ADR-0010 / module-map §4):** the `notifications ⇒ customers` outcome row (D-B8).
- **Amendment 4 (IMPLEMENTATION-PLAN):** 57c-1 before 57-2 (D-A12); rows 59b and 60 follow RT-Q1 (answered by Abu Salem), RT-Q2 (approved) and RT-Q11 (answered: a rating-only `apps/menu`); rating
  sends go live only after 60-1, 60-2 and 61-1 are deployed and verified.
- **Amendment 5 (ADR-0010 addendum, docs PR A-0):** orders as a `StaffColumnsPort` consumer (D-A3), worker orders as
  an `AlertRulesPort` consumer (D-B14) and worker customers' new `BranchScheduleHoursPort` (D-B3), with their module-map §3
  rows; before 57c-1, 57-2, 59-1 and 62-3.
- **Amendment 6 (ADR-0010 addendum, docs PR A-1; the rating track resumes):** customers'
  `RatingAlertRecipientsPort` read from identity (role members covering a branch, and the effective
  ratings-read permission of each recipient, RT-Q7), with its module-map §3 row; before 61-1 — **superseded by
  ADR-0010 addendum A-2 (61-1a): the API ports are withdrawn unbuilt and the reads are worker-owned, with
  `customers → identity` kept.**
- **Amendment 7 (accepted ADR text that Abu Salem's picks of 2026-10-22 outdate):** ADR-0010's staff-columns addendum
  (the months-back values 1–24 and the `manage:settings:business` editor, MY-Q2, MY-Q5, MY-Q9; its alert-rules lines, AL-Q1) and
  ADR-0011 §8 (comments for every holder of `read:service-sessions:branch`, RT-Q7b) are amended by the sub-PR that touches them
  (57c-1's follow-ups #496/#497, 62-1's follow-up #495, and A-1 / 61-2 for ADR-0011); this PR does not edit an accepted ADR.
- **New ADR:** the rating token codec and key custody (RT-Q1, 59b-1). Row 60-2 needs one before its code: RT-Q11 adds a new
  deployable, a rating-only copy of `apps/menu` on its own address (`apps/menu` is planned in `06` §2, so Next.js itself
  needs no new-framework ADR, but its deploy target does); running it on staging is a server change and needs Waleed's typed yes.
- This spec builds no per-message cap or metering for rating messages; who bears the WhatsApp cost is outside this
  slice (per-tenant usage metering is PRD P5-T4.9).
- Rating requests and alerts are polled screens (SPEC §2: no realtime in Phase 1).
- Phase 1 has no production data; the bootstrap of 59-1 (FR-B02b) schedules only requests whose deadline is still ahead.
