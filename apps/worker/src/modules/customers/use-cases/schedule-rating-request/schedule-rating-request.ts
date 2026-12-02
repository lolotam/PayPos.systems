import type { Tx } from '@pospay/db';
import { decideRequest, outsideBootstrapWindow } from '../../domain/schedule-decision.ts';
import { ratingSchedule } from '../../domain/rating-schedule.ts';
import {
  isCoveredByPreviousDayOvernightRequest,
  isHistoricalEvidenceRequest,
  isUnresolvedPreCutoverVisit,
  requestDayOf,
  SessionRequestDayMismatchError,
  verifiedRecoveryCutoff,
} from '../../domain/request-day.ts';
import { trustedRecordedCutoff } from '../../domain/late-entry.ts';
import {
  dayWindow,
  resolveUnassignedSessions,
  sessionsOfDay,
  withAssignedRequestDays,
  withoutRefusedSessions,
  type ActiveLine,
  type AssignedRequestDay,
  type BranchSchedule,
  type LegacyOvernightCoverage,
  type UnassignedSessionTrigger,
} from '../../domain/sessions-of-day.ts';
import { addCivilDays } from '../../domain/zoned-time.ts';
import { loadLegacyOvernightCoverage } from '../previous-day-coverage.ts';
import type { Clock, IdGenerator } from '../../ports/clock.port.ts';
import type { SessionRequestDayState } from '../../ports/day-sessions.port.ts';
import type {
  RatingRequestKey,
  RatingRequestRow,
} from '../../ports/rating-request.repository.ts';

export { SessionRequestDayMismatchError };

export type {
  DayState,
  ResolvedUnassignedDay,
  ScheduleOutcome,
  ScheduleRatingRequestInput,
  ScheduleRatingRequestPorts,
} from './schedule-rating-request.types.ts';

import type {
  DayState,
  ResolvedUnassignedDay,
  ScheduleOutcome,
  ScheduleRatingRequestInput,
  ScheduleRatingRequestPorts,
} from './schedule-rating-request.types.ts';

function sameSchedule(
  row: RatingRequestRow,
  next: { branchId: string; dueAt: Date; sendDeadline: Date | null },
): boolean {
  return (
    row.status === 'SCHEDULED' &&
    row.branchId === next.branchId &&
    row.dueAt.getTime() === next.dueAt.getTime() &&
    (row.sendDeadline?.getTime() ?? null) === (next.sendDeadline?.getTime() ?? null)
  );
}

/** يعيد حساب طلب يوم التقييم من حالة الزيارات الموثوقة تحت قفل الصف. */
export class ScheduleRatingRequest {
  /**
   * عدد الزيارات التي بقيت بلا يوم مثبَّت لأنها من كوكورت ما قبل القطع. العدد عدّ مجمّع بلا
   * أي هوية: لا شركة ولا عميل ولا زيارة، فيسجَّل عدداً فقط.
   */
  private unresolvedPreCutoverCount = 0;

  constructor(
    private readonly ports: ScheduleRatingRequestPorts,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  /** عدد الزيارات التي بقيت بلا يوم مثبَّت منذ إنشاء هذا المجدول. */
  get unresolvedPreCutover(): number {
    return this.unresolvedPreCutoverCount;
  }

  async execute(tx: Tx, input: ScheduleRatingRequestInput): Promise<ScheduleOutcome> {
    if (!(await this.ports.switch.enabled(tx, input.companyId, input.businessId)))
      return 'SWITCH_OFF';
    const visit = await this.readVisitState(tx, input);
    // زيارة من كوكورت ما قبل القطع بلا يوم مثبَّت: يومها لم يثبُته أي طلب تاريخي، فلا يُشتق
    // لها يوم من مواعيد الفرع الحالية ولا تُنسب لطلب تقييم ولا تُطلب.
    if (visit !== null && isUnresolvedPreCutoverVisit(visit)) {
      // نتيجة `PRE_CUTOVER_UNRESOLVED` صريحةً: الزيارة من كوكورت ما قبل القطع بلا يوم مثبَّت،
      // فلا تُنسب لطلب تقييم ولا تُطلب. وهي تُعدّ هنا فلا تسقط في مسار صامت.
      this.unresolvedPreCutoverCount += 1;
      return 'PRE_CUTOVER_UNRESOLVED';
    }
    const place = await this.ports.hours.hours(tx, input.companyId, input.branchId);
    if (place === null) throw new Error('RATING_BRANCH_NOT_FOUND');
    const dbDay = visit?.requestDay ?? null;
    const storedDay = dbDay ?? input.requestDay ?? null;
    const isDayPersisted =
      dbDay !== null ||
      (this.ports.daySessions.readRequestDayState === undefined && input.requestDay != null);
    const resolved =
      storedDay !== null
        ? { day: storedDay, computedDay: storedDay, usedLegacyOvernight: false }
        : await this.resolveUnassignedDay(tx, input, place);
    const day = resolved.day;
    const key: RatingRequestKey = {
      companyId: input.companyId,
      businessId: input.businessId,
      customerId: input.customerId,
      businessDate: day,
    };
    const storedForAssign = isDayPersisted ? storedDay : null;
    const row = await this.lockOrInsert(tx, input, key, place, storedForAssign);
    this.assertLockedLegacyCoverage(input, place, resolved, storedDay, row);
    if (row === null) return 'NOTHING_TO_SCHEDULE';
    if (
      row.status !== 'SCHEDULED' &&
      !(row.status === 'CANCELLED' && row.cancelReason === 'NO_ACTIVE_LINE')
    ) {
      const verified = verifiedRecoveryCutoff(resolved.usedLegacyOvernight, row, input.branchId);
      const cutoff = verified ?? trustedRecordedCutoff(day, place.timeZone, place.openingHours);
      await this.persistSingleInputSessionDay(tx, input, storedForAssign, day, cutoff);
      return 'LEFT_AS_IS';
    }
    const trigger = this.scheduleTrigger(input, storedForAssign, resolved, row);
    const state = await this.loadDayState(tx, input, day, place, true, trigger, row);
    const now = this.clock.now();
    const decision = decideRequest(state.sessions, state.placeByBranch, now, input.bootstrapCutoff);
    if (decision.kind === 'OUTSIDE_BOOTSTRAP_WINDOW') return 'LEFT_AS_IS';
    if (decision.kind === 'NO_ACTIVE_LINE') {
      if (row.status === 'SCHEDULED')
        await this.ports.requests.cancel(tx, key, 'NO_ACTIVE_LINE', now);
      return 'NO_ACTIVE_LINE';
    }
    if (decision.kind === 'PAST_DEADLINE') {
      await this.ports.requests.cancel(tx, key, 'PAST_DEADLINE', now);
      return 'PAST_DEADLINE';
    }
    if (sameSchedule(row, decision)) return 'SCHEDULED';
    await this.ports.requests.schedule(tx, key, decision, now);
    return 'SCHEDULED';
  }

  /** يقرأ حالة يوم الطلب المحفوظ للزيارة مع علامة كوكورت ما قبل القطع. */
  private async readVisitState(
    tx: Tx,
    input: ScheduleRatingRequestInput,
  ): Promise<SessionRequestDayState | null> {
    const read = this.ports.daySessions.readRequestDayState;
    if (input.sessionId === undefined || read === undefined) return null;
    return read(tx, input.companyId, input.businessId, input.sessionId);
  }

  private assertLockedLegacyCoverage(
    input: ScheduleRatingRequestInput,
    place: BranchSchedule,
    resolved: ResolvedUnassignedDay,
    storedDay: string | null,
    row: RatingRequestRow | null,
  ): void {
    if (storedDay !== null || !resolved.usedLegacyOvernight) return;
    const visit =
      resolved.recordedAt === undefined
        ? { branchId: input.branchId, occurredAt: input.occurredAt }
        : { branchId: input.branchId, occurredAt: input.occurredAt, recordedAt: resolved.recordedAt };
    if (
      row === null ||
      row.status === 'CANCELLED' ||
      !isCoveredByPreviousDayOvernightRequest(
        visit,
        {
          businessDate: resolved.day,
          branchId: row.branchId,
          dueAt: row.dueAt,
          sendDeadline: row.sendDeadline,
          claimedAt: row.claimedAt ?? null,
        },
        place.timeZone,
      )
    ) {
      throw new SessionRequestDayMismatchError(
        input.sessionId ?? '',
        resolved.day,
        resolved.computedDay,
      );
    }
  }

  /**
   * الزيارة المحفِّزة التي تُثبَّت في هذه المعاملة: أول يوم محسوب لها هو يوم الطلب المطلوب،
   * وقد لا تكون لها بنود نشطة، فحدّها المُثبَت هو الحد الموثوق الذي أثبت انتماءها تحت القفل.
   */
  private scheduleTrigger(
    input: ScheduleRatingRequestInput,
    storedForAssign: string | null,
    resolved: ResolvedUnassignedDay,
    row: RatingRequestRow,
  ): UnassignedSessionTrigger | undefined {
    if (storedForAssign !== null || input.sessionId === undefined) return undefined;
    return {
      sessionId: input.sessionId,
      branchId: input.branchId,
      recordedCutoff: verifiedRecoveryCutoff(resolved.usedLegacyOvernight, row, input.branchId),
    };
  }

  private async resolveUnassignedDay(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    place: BranchSchedule,
  ): Promise<ResolvedUnassignedDay> {
    const computedDay = requestDayOf(input.occurredAt, place.timeZone, place.openingHours);
    if (this.ports.requests.findPreviousDayRequest === undefined) {
      return { day: computedDay, computedDay, usedLegacyOvernight: false };
    }
    const previous = await this.ports.requests.findPreviousDayRequest(tx, {
      companyId: input.companyId,
      businessId: input.businessId,
      customerId: input.customerId,
      previousDate: addCivilDays(computedDay, -1),
    });
    if (previous === null || previous.branchId !== input.branchId) {
      return { day: computedDay, computedDay, usedLegacyOvernight: false };
    }
    const dbRecordedAt =
      input.sessionId !== undefined && this.ports.daySessions.readRecordedAt !== undefined
        ? await this.ports.daySessions.readRecordedAt(
            tx,
            input.companyId,
            input.businessId,
            input.sessionId,
          )
        : null;
    const recordedAt = dbRecordedAt ?? input.recordedAt;
    const visit =
      recordedAt === undefined
        ? { branchId: input.branchId, occurredAt: input.occurredAt }
        : { branchId: input.branchId, occurredAt: input.occurredAt, recordedAt };
    const covered = isCoveredByPreviousDayOvernightRequest(visit, previous, place.timeZone);
    return {
      day: covered ? previous.businessDate : computedDay,
      computedDay,
      usedLegacyOvernight: covered,
      ...(recordedAt === undefined ? {} : { recordedAt }),
    };
  }

  private async lockOrInsert(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    key: RatingRequestKey,
    place: BranchSchedule,
    storedDay: string | null,
  ): Promise<RatingRequestRow | null> {
    const existing = await this.ports.requests.lock(tx, key);
    if (existing !== null) return existing;
    const initial = await this.loadDayState(tx, input, key.businessDate, place, false, undefined);
    const latest = initial.sessions.at(-1);
    if (latest === undefined) {
      // PP-286 T-3: أول يوم محسوب للزيارة المحفِّزة يُثبَّت حتى لو لم تكن مؤهلة للجدولة (تأخرت
      // أو بلا بنود نشطة)، فإمكان تأخر الجدولة لا ينقل الزيارة إلى يوم آخر.
      const cutoff = trustedRecordedCutoff(key.businessDate, place.timeZone, place.openingHours);
      await this.persistSingleInputSessionDay(tx, input, storedDay, key.businessDate, cutoff);
      return null;
    }
    const latestPlace = initial.placeByBranch.get(latest.branchId);
    if (latestPlace === undefined) throw new RangeError('BRANCH_SCHEDULE_MISSING');
    const schedule = ratingSchedule(latest, latestPlace.openingHours, latestPlace.timeZone);
    if (outsideBootstrapWindow(latest.occurredAt, schedule.sendDeadline, input.bootstrapCutoff)) {
      const cutoff = trustedRecordedCutoff(key.businessDate, place.timeZone, place.openingHours);
      await this.persistSingleInputSessionDay(tx, input, storedDay, key.businessDate, cutoff);
      return null;
    }
    await this.ports.requests.insertIfAbsent(tx, key, {
      id: this.ids.newId(),
      branchId: latest.branchId,
      ...schedule,
    });
    const inserted = await this.ports.requests.lock(tx, key);
    if (inserted === null) throw new Error('RATING_REQUEST_MISSING');
    return inserted;
  }

  private async persistSingleInputSessionDay(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    storedDay: string | null,
    day: string,
    recordedCutoff: Date | null,
  ): Promise<void> {
    if (
      storedDay !== null ||
      input.sessionId === undefined ||
      this.ports.daySessions.assignRequestDay === undefined
    )
      return;
    const persisted = await this.ports.daySessions.assignRequestDay(
      tx,
      input.companyId,
      input.businessId,
      input.sessionId,
      day,
      recordedCutoff,
    );
    // الزيارة من كوكورت ما قبل القطع لا تُثبَّت لها يوم، فتبقى بلا يوم ولا طلب تقييم، وهي
    // نتيجة `PRE_CUTOVER_UNRESOLVED` تُعدّ ولا تسقط في مسار صامت.
    if (persisted.status === 'PRE_CUTOVER_UNRESOLVED') {
      this.unresolvedPreCutoverCount += 1;
      return;
    }
    if (persisted.requestDay !== day)
      throw new SessionRequestDayMismatchError(input.sessionId, day, persisted.requestDay);
  }

  private async loadDayState(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    day: string,
    place: BranchSchedule,
    assignMissingDays: boolean,
    trigger: UnassignedSessionTrigger | undefined,
    requestRow?: RatingRequestRow,
  ): Promise<DayState> {
    const window = dayWindow(day);
    const lines = await this.ports.daySessions.activeLines(
      tx, input.companyId, input.businessId, input.customerId, window.from, window.to,
    );
    if (input.sessionId !== undefined) {
      const assigned = lines.find((l) => l.sessionId === input.sessionId && l.requestDay != null);
      if (assigned?.requestDay != null && assigned.requestDay !== day) {
        throw new SessionRequestDayMismatchError(input.sessionId, day, assigned.requestDay);
      }
    }
    const placeByBranch = await this.loadBranchSchedules(tx, input, place, lines);
    // الطلب الملغى يبقى متاحاً لإحياءه، لكنه لا دليل تاريخي: لا يثبت يوم زيارة ولا حدّ تسجيل،
    // فلا تُشتق من مواعيده المنقضية تغطية لزيارة أخرى ولا حدٌ لفرعها.
    const evidenceRequest =
      requestRow !== undefined && isHistoricalEvidenceRequest(requestRow) ? requestRow : undefined;
    const legacyOvernight = await loadLegacyOvernightCoverage(tx, {
      companyId: input.companyId,
      businessId: input.businessId,
      customerId: input.customerId,
      day,
      hasUnassignedLines: lines.some((line) => line.requestDay == null),
      ...(evidenceRequest === undefined ? {} : { currentRequest: evidenceRequest }),
      placeByBranch,
      hours: this.ports.hours,
      findPreviousDayRequest: this.ports.requests.findPreviousDayRequest,
    });
    const resolvedLines = assignMissingDays
      ? await this.assignPendingSessionDays(
          tx, input, day, lines, placeByBranch, trigger, legacyOvernight,
        )
      : lines;
    // صف الطلب يحمل فرع الطلب وموعد استحقاقه وموعده النهائي، فهو حدّه التاريخي المقيد بفرعه.
    const cutoff = evidenceRequest;
    return {
      sessions: sessionsOfDay(resolvedLines, placeByBranch, day, cutoff, legacyOvernight),
      placeByBranch,
      lines: resolvedLines,
    };
  }

  private async loadBranchSchedules(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    place: BranchSchedule,
    lines: readonly ActiveLine[],
  ): Promise<Map<string, BranchSchedule>> {
    const placeByBranch = new Map<string, BranchSchedule>([[input.branchId, place]]);
    for (const branchId of new Set(lines.map((line) => line.branchId))) {
      if (placeByBranch.has(branchId)) continue;
      const branch = await this.ports.hours.hours(tx, input.companyId, branchId);
      if (branch === null) throw new Error('RATING_BRANCH_NOT_FOUND');
      placeByBranch.set(branchId, branch);
    }
    return placeByBranch;
  }

  private async assignPendingSessionDays(
    tx: Tx,
    input: ScheduleRatingRequestInput,
    day: string,
    lines: readonly ActiveLine[],
    placeByBranch: ReadonlyMap<string, BranchSchedule>,
    trigger?: UnassignedSessionTrigger,
    legacyOvernight?: LegacyOvernightCoverage,
  ): Promise<readonly ActiveLine[]> {
    const assign = this.ports.daySessions.assignRequestDay;
    if (assign === undefined) return lines;
    const pendingSessions = resolveUnassignedSessions(
      lines,
      placeByBranch,
      day,
      trigger,
      legacyOvernight,
    );
    if (pendingSessions.length === 0) return lines;
    const assignedBySessionId = new Map<string, AssignedRequestDay>();
    const refused = new Set<string>();
    for (const pending of pendingSessions) {
      const persisted = await assign(
        tx,
        input.companyId,
        input.businessId,
        pending.sessionId,
        day,
        pending.recordedCutoff,
      );
      // زيارة من كوكورت ما قبل القطع لا تُثبَّت لها يوم، فتبقى خارج يوم الطلب بلا نسبة، وهي
      // نتيجة `PRE_CUTOVER_UNRESOLVED` تُعدّ ولا تسقط في مسار صامت.
      if (persisted.status === 'PRE_CUTOVER_UNRESOLVED') {
        this.unresolvedPreCutoverCount += 1;
        refused.add(pending.sessionId);
        continue;
      }
      if (pending.sessionId === input.sessionId && persisted.requestDay !== day) {
        throw new SessionRequestDayMismatchError(pending.sessionId, day, persisted.requestDay);
      }
      assignedBySessionId.set(pending.sessionId, {
        requestDay: persisted.requestDay,
        recordedCutoff: persisted.recordedCutoff,
      });
    }
    return withAssignedRequestDays(withoutRefusedSessions(lines, refused), assignedBySessionId);
  }
}
