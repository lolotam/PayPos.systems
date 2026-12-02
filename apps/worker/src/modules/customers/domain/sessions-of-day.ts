import { historicalRecordingCutoff, isLateEntry, trustedRecordedCutoff } from './late-entry.ts';
import type { OpeningHoursValue } from './opening-hours.ts';
import {
  isCoveredByPreviousDayOvernightRequest,
  requestDayOf,
  type PreviousDayOvernightRequest,
} from './request-day.ts';
import { addCivilDays } from './zoned-time.ts';

const MAX_POSITIVE_OFFSET_MS = 14 * 60 * 60 * 1000;
const MAX_NEGATIVE_OFFSET_MS = 12 * 60 * 60 * 1000;

/** بند خدمة نشط مع وقتي الزيارة والتسجيل ومنفذيها المطلوب إسنادهم. */
export interface ActiveLine {
  readonly lineId: string;
  readonly sessionId: string;
  readonly branchId: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
  readonly businessTimezone: string;
  readonly requestDay?: string | null;
  /** حد التسجيل المحفوظ على الزيارة نفسها: حد فرعها هي وقت تثبيت يوم الطلب. */
  readonly ratingRecordedCutoff?: Date | null;
  readonly performers: readonly { readonly employeeId: string; readonly shareBps: number }[];
}

/** مواعيد الفرع ومنطقته اللازمتان لتصفية جلسات يوم الطلب. */
export interface BranchSchedule {
  readonly openingHours: OpeningHoursValue | null;
  readonly timeZone: string;
}

/** سياق طلبات قائمة يسمح بإسناد الزيارات الليلية القديمة غير الموسومة لليوم الصحيح ومنع امتصاصها لليوم التالي. */
export interface LegacyOvernightCoverage {
  readonly request?: PreviousDayOvernightRequest | undefined;
  readonly requestBranchTimeZone?: string | undefined;
  readonly previousDayRequest?: PreviousDayOvernightRequest | undefined;
  readonly previousRequestBranchTimeZone?: string | undefined;
}

/** سياق الموعد النهائي التاريخي المقيد بفرع الطلب لمنع تسرب السماح لفروع أخرى وبقائه بعد مسح الساعات. */
export interface HistoricalBranchCutoff {
  readonly branchId: string;
  readonly sendDeadline: Date | null;
  readonly dueAt: Date;
}

/** زيارة واحدة مجمعة من بنودها النشطة بعد تطبيق قواعد يوم التقييم. */
export interface DaySession {
  readonly sessionId: string;
  readonly branchId: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
  readonly requestDay?: string;
  readonly lines: readonly ActiveLine[];
}

/**
 * يحسب أوسع نافذة UTC يمكن أن تحتوي يوماً محلياً وذيله الليلي في كل مناطق IANA.
 *
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @returns from شامل وto غير شامل للتمرير إلى activeLines
 */
export function dayWindow(day: string): { from: Date; to: Date } {
  const start = Date.parse(`${day}T00:00:00Z`);
  const afterNextDay = Date.parse(`${addCivilDays(day, 2)}T00:00:00Z`);
  return {
    from: new Date(start - MAX_POSITIVE_OFFSET_MS),
    to: new Date(afterNextDay + MAX_NEGATIVE_OFFSET_MS),
  };
}

/** حسم يوم زيارة غير موسومة: يومها والطلب التاريخي الذي أثبت انتماءها إن وُجد. */
interface UnassignedLineDay {
  readonly day: string;
  /** الطلب الذي أثبت انتماء الزيارة إلى يومها في الاسترداد التاريخي، إن وُجد. */
  readonly provenRequest?: PreviousDayOvernightRequest | undefined;
}

function resolveUnassignedLineDay(
  line: ActiveLine,
  place: BranchSchedule,
  day: string,
  legacyOvernight?: LegacyOvernightCoverage,
): UnassignedLineDay {
  const computed = requestDayOf(line.occurredAt, place.timeZone, place.openingHours);
  const nextCivilDay = addCivilDays(day, 1);
  const prevCivilDay = addCivilDays(day, -1);
  const visit = {
    branchId: line.branchId,
    occurredAt: line.occurredAt,
    recordedAt: line.recordedAt,
  };
  if (
    computed === nextCivilDay &&
    legacyOvernight?.request !== undefined &&
    legacyOvernight.request.businessDate === day &&
    isCoveredByPreviousDayOvernightRequest(
      visit,
      legacyOvernight.request,
      legacyOvernight.requestBranchTimeZone ?? place.timeZone,
    )
  ) {
    return { day, provenRequest: legacyOvernight.request };
  }
  if (
    computed === day &&
    legacyOvernight?.previousDayRequest !== undefined &&
    legacyOvernight.previousDayRequest.businessDate === prevCivilDay &&
    isCoveredByPreviousDayOvernightRequest(
      visit,
      legacyOvernight.previousDayRequest,
      legacyOvernight.previousRequestBranchTimeZone ?? place.timeZone,
    )
  ) {
    return { day: prevCivilDay, provenRequest: legacyOvernight.previousDayRequest };
  }
  return { day: computed };
}

/**
 * حد التسجيل الموثوق للزيارة عند تثبيت يومها: الاسترداد التاريخي يثبت الانتماء بطلب فرع
 * الزيارة نفسه، فموعده النهائي المحفوظ هو حدّها الموثوق؛ والزيارة المحفِّزة التي ثبت
 * انتماؤها تحت قفل الطلب تأخذ الحد نفسه حتى بلا بنود نشطة، لأن الحد المُثبَّت لا يُصحَّح
 * لاحقاً؛ وغيره فلا دليل إلا إغلاق فرع الزيارة في يومها، فلا يُشتق حدٌ من لحظة تسجيل
 * الزيارة ولا من فرع آخر.
 *
 * @param provenRequest الطلب الذي أثبت انتماء الزيارة في الاسترداد التاريخي أو undefined
 * @param branchId فرع الزيارة
 * @param day يوم الطلب الذي ستُثبَّت له الزيارة
 * @param place مواعيد فرع الزيارة ومنطقته
 * @param verifiedCutoff الحد الموثوق المُثبَت تحت قفل الطلب أو undefined بلا حد مُثبَت
 * @returns حد التسجيل الموثوق أو null بلا حد معروف
 */
function recordedCutoffForAssignment(
  provenRequest: PreviousDayOvernightRequest | undefined,
  branchId: string,
  day: string,
  place: BranchSchedule,
  verifiedCutoff?: Date | undefined,
): Date | null {
  if (provenRequest !== undefined && provenRequest.branchId === branchId) {
    return provenRequest.sendDeadline;
  }
  if (verifiedCutoff !== undefined) return verifiedCutoff;
  return trustedRecordedCutoff(day, place.timeZone, place.openingHours);
}

function cutoffPolicyForSession(
  first: ActiveLine,
  historicalCutoff: HistoricalBranchCutoff | null | undefined,
): { readonly branchDeadline: Date | null; readonly sessionCutoff: Date | null } {
  // حد الزيارة المحفوظ على صفها حد فرعها هي وقت تثبيت يوم الطلب، فيسبق حد أي طلب ولا يُقاس على فرع آخر.
  const sessionCutoff = first.ratingRecordedCutoff ?? null;
  // حد التسجيل التاريخي يبقى مقيداً بفرع الطلب: لا يُطبَّق حد فرع آخر على زيارة فرع آخر.
  if (historicalCutoff == null || historicalCutoff.branchId !== first.branchId) {
    return { branchDeadline: null, sessionCutoff };
  }
  return {
    branchDeadline: historicalRecordingCutoff(
      historicalCutoff.sendDeadline,
      historicalCutoff.dueAt,
    ),
    sessionCutoff,
  };
}

/**
 * يجمع البنود في زيارات ويحتفظ بيوم الطلب المطلوب والتسجيل غير المتأخر فقط، مرتباً زمنياً.
 *
 * @param lines البنود النشطة داخل نافذة البحث الواسعة
 * @param placeByBranch مواعيد ومنطقة كل فرع ظاهر في البنود
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @param historicalCutoff الموعد النهائي التاريخي المقيد بفرع الطلب لحفظ السماح الليلي بعد مسح الساعات
 * @param legacyOvernight سياق الطلبات القائمة لحسم انتماء الزيارات غير الموسومة عند تغير الساعات
 * @returns الزيارات تصاعدياً بوقت الحدوث ثم sessionId؛ آخر عنصر هو الأحدث
 */
export function sessionsOfDay(
  lines: readonly ActiveLine[],
  placeByBranch: ReadonlyMap<string, BranchSchedule>,
  day: string,
  historicalCutoff?: HistoricalBranchCutoff | null | undefined,
  legacyOvernight?: LegacyOvernightCoverage,
): DaySession[] {
  const grouped = new Map<string, ActiveLine[]>();
  for (const line of lines) {
    const sessionLines = grouped.get(line.sessionId) ?? [];
    sessionLines.push(line);
    grouped.set(line.sessionId, sessionLines);
  }
  const sessions: DaySession[] = [];
  for (const [sessionId, sessionLines] of grouped) {
    const first = sessionLines[0];
    if (first === undefined) continue;
    const place = placeByBranch.get(first.branchId);
    if (place === undefined) throw new RangeError('BRANCH_SCHEDULE_MISSING');
    const sessionDay =
      first.requestDay ?? resolveUnassignedLineDay(first, place, day, legacyOvernight).day;
    if (sessionDay !== day) continue;
    const policy = cutoffPolicyForSession(first, historicalCutoff);
    if (
      isLateEntry(
        first.recordedAt,
        day,
        place.timeZone,
        place.openingHours,
        first.occurredAt,
        { request: policy.branchDeadline, session: policy.sessionCutoff },
      )
    )
      continue;
    sessions.push({
      sessionId,
      branchId: first.branchId,
      occurredAt: first.occurredAt,
      recordedAt: first.recordedAt,
      requestDay: sessionDay,
      lines: sessionLines,
    });
  }
  return sessions.sort(
    (left, right) =>
      left.occurredAt.getTime() - right.occurredAt.getTime() ||
      left.sessionId.localeCompare(right.sessionId),
  );
}

/** حسم زيارة غير مثبَّتة يومها: معرّفها وحد التسجيل الموثوق عند تثبيت يومها. */
export interface ResolvedUnassignedSession {
  readonly sessionId: string;
  /** حد التسجيل الموثوق لفرع الزيارة عند تثبيت يوم الطلب. */
  readonly recordedCutoff: Date | null;
}

/** الزيارة المحفِّزة للجدولة: أول يوم محسوب لها هو يوم الطلب المطلوب، وقد لا تكون لها بنود نشطة. */
export interface UnassignedSessionTrigger {
  /** معرّف الزيارة المحفِّزة. */
  readonly sessionId: string;
  /** فرع الزيارة المحفِّزة. */
  readonly branchId: string;
  /** الحد الموثوق المُثبَت تحت قفل الطلب للزيارة المحفِّزة، أو undefined بلا حد مُثبَت. */
  readonly recordedCutoff?: Date | undefined;
}

/**
 * يستخرج الزيارات غير المثبَّت يومها والتابعة ليوم الطلب المطلوب بترتيب قفل موحّد، مع حد
 * التسجيل الموثوق لكل زيارة: الموعد النهائي المحفوظ للطلب التاريخي الذي أثبت انتماءها إن وُجد،
 * وإلا حدّ فرع الزيارة في ذلك اليوم.
 *
 * @param lines البنود النشطة داخل نافذة البحث
 * @param placeByBranch خريطة مواعيد ومنطقة كل فرع ظاهر في البنود
 * @param day يوم الطلب بصيغة YYYY-MM-DD
 * @param trigger الزيارة المحفِّزة أول يوم محسوب لها هو يوم الطلب المطلوب؛ تُدرَج في الترتيب ما
 * لم يكن لها يوم محفوظ بعد، حتى لو استبعدها شرط التأخر، لأن أهلية الجدولة قرارٌ غير هوية اليوم
 * @param legacyOvernight سياق الطلب القائم لاسترداد الزيارات الليلية القديمة غير الموسومة بعد تعديل الساعات
 * @returns الزيارات الفريدة مرتبة تصاعدياً لتفادي تعارض ترتيب الأقفال
 */
export function resolveUnassignedSessions(
  lines: readonly ActiveLine[],
  placeByBranch: ReadonlyMap<string, BranchSchedule>,
  day: string,
  trigger?: UnassignedSessionTrigger | undefined,
  legacyOvernight?: LegacyOvernightCoverage | undefined,
): ResolvedUnassignedSession[] {
  const pendingSessionIds = new Set<string>();
  const alreadyAssignedIds = new Set<string>();
  const resolutionBySessionId = new Map<string, UnassignedLineDay>();
  const branchBySessionId = new Map<string, string>();
  for (const line of lines) {
    branchBySessionId.set(line.sessionId, line.branchId);
    if (line.requestDay != null) {
      alreadyAssignedIds.add(line.sessionId);
      continue;
    }
    if (pendingSessionIds.has(line.sessionId)) continue;
    const place = placeByBranch.get(line.branchId);
    if (place === undefined) throw new RangeError('BRANCH_SCHEDULE_MISSING');
    const resolution = resolveUnassignedLineDay(line, place, day, legacyOvernight);
    resolutionBySessionId.set(line.sessionId, resolution);
    if (resolution.day !== day) continue;
    const branchDeadline =
      legacyOvernight?.request?.branchId === line.branchId
        ? historicalRecordingCutoff(
            legacyOvernight.request.sendDeadline,
            legacyOvernight.request.dueAt,
          )
        : null;
    if (
      !isLateEntry(
        line.recordedAt,
        day,
        place.timeZone,
        place.openingHours,
        line.occurredAt,
        { request: branchDeadline, session: line.ratingRecordedCutoff ?? null },
      )
    ) {
      pendingSessionIds.add(line.sessionId);
    }
  }
  // الزيارة المحفِّزة: يومها المحسوب أول مرة هو يوم الطلب المطلوب، فاستبعادها بشرط التأخر لا ينقلها
  // إلى يوم آخر، ولا يصلح أن يُكتب لها يوم غير المحسوب.
  if (trigger !== undefined && !alreadyAssignedIds.has(trigger.sessionId)) {
    pendingSessionIds.add(trigger.sessionId);
  }
  return [...pendingSessionIds]
    .sort()
    .map((sessionId) =>
      assignmentOf(
        sessionId,
        branchBySessionId,
        resolutionBySessionId,
        placeByBranch,
        day,
        trigger,
      ),
    );
}

/**
 * حسم زيارة واحدة: حد التسجيل الموثوق الذي يُثبَّت معها.
 *
 * @param sessionId معرّف الزيارة
 * @param branchBySessionId فرع كل زيارة ظاهرة في البنود
 * @param resolutionBySessionId حسم يوم كل زيارة غير مثبَّتة
 * @param placeByBranch خريطة مواعيد ومنطقة كل فرع ظاهر في البنود
 * @param day يوم الطلب الذي ستُثبَّت له الزيارة
 * @param trigger الزيارة المحفِّزة وحدّها الموثوق المُثبَت تحت قفل الطلب
 * @returns الحسم: معرّف الزيارة وحد التسجيل
 */
function assignmentOf(
  sessionId: string,
  branchBySessionId: ReadonlyMap<string, string>,
  resolutionBySessionId: ReadonlyMap<string, UnassignedLineDay>,
  placeByBranch: ReadonlyMap<string, BranchSchedule>,
  day: string,
  trigger?: UnassignedSessionTrigger | undefined,
): ResolvedUnassignedSession {
  const branchId = branchBySessionId.get(sessionId) ?? trigger?.branchId;
  if (branchId === undefined) throw new RangeError('BRANCH_SCHEDULE_MISSING');
  const place = placeByBranch.get(branchId);
  if (place === undefined) throw new RangeError('BRANCH_SCHEDULE_MISSING');
  const isTrigger = trigger !== undefined && trigger.sessionId === sessionId;
  return {
    sessionId,
    recordedCutoff: recordedCutoffForAssignment(
      resolutionBySessionId.get(sessionId)?.provenRequest,
      branchId,
      day,
      place,
      isTrigger ? trigger.recordedCutoff : undefined,
    ),
  };
}

/** يوم طلب التقييم وحد التسجيل الموثوق لفرع الزيارة كما حُفظا معاً على صف الزيارة. */
export interface AssignedRequestDay {
  readonly requestDay: string;
  readonly recordedCutoff: Date | null;
}

/**
 * نتيجة تثبيت يوم طلب التقييم لزيارة: القيم المحفوظة على صفها، أو بقاؤها بلا يوم مثبَّت.
 * الحالة الثانية هي `PRE_CUTOVER_UNRESOLVED` بعينها: الزيارة من كوكورت ما قبل القطع ولم يثبُت
 * لها يوم، فلا تُنسب إلى طلب تقييم ولا تُطلب ولا تُنسب إلى منفذيه.
 */
export type AssignedRequestDayResult =
  | { readonly status: 'STORED'; readonly requestDay: string; readonly recordedCutoff: Date | null }
  | {
      readonly status: 'PRE_CUTOVER_UNRESOLVED';
      readonly requestDay: null;
      readonly recordedCutoff: null;
    };

/**
 * يعكس أيام الطلب المثبَّتة حديثاً على البنود النشطة غير المحفوظ يومها بعد.
 *
 * @param lines البنود النشطة المقروءة داخل المعاملة
 * @param assignedBySessionId خريطة يوم الطلب وحد التسجيل المحفوظ لكل معرّف زيارة جرى تثبيته
 * @returns البنود مع تعبئة requestDay وحد التسجيل للزيارات المثبَّتة حديثاً
 */
export function withAssignedRequestDays(
  lines: readonly ActiveLine[],
  assignedBySessionId: ReadonlyMap<string, AssignedRequestDay>,
): readonly ActiveLine[] {
  if (assignedBySessionId.size === 0) return lines;
  return lines.map((line) => {
    if (line.requestDay != null) return line;
    const assigned = assignedBySessionId.get(line.sessionId);
    if (assigned === undefined) return line;
    return {
      ...line,
      requestDay: assigned.requestDay,
      ratingRecordedCutoff: assigned.recordedCutoff,
    };
  });
}

/**
 * يزيل من البنود الزيارات التي رفضت تثبيت يومها: هي بلا يوم مثبَّت، فلا تدخل يوم طلب ولا
 * تُنسب إلى منفذيه ولا تمنح الطلب أهلية.
 *
 * @param lines البنود النشطة المقروءة داخل المعاملة
 * @param refusedSessionIds معرّفات الزيارات التي رفض الكتابة تثبيت يومها
 * @returns البنود بدون الزيارات المرفوضة
 */
export function withoutRefusedSessions(
  lines: readonly ActiveLine[],
  refusedSessionIds: ReadonlySet<string>,
): readonly ActiveLine[] {
  if (refusedSessionIds.size === 0) return lines;
  return lines.filter((line) => !refusedSessionIds.has(line.sessionId));
}
