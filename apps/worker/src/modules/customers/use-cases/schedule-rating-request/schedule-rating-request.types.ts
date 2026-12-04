import type { BranchScheduleHoursPort } from '../../ports/branch-schedule-hours.port.ts';
import type { DaySessionsPort } from '../../ports/day-sessions.port.ts';
import type { RatingRequestRepository } from '../../ports/rating-request.repository.ts';
import type { RatingRequestsSwitchPort } from '../../ports/rating-requests-switch.port.ts';
import type { ActiveLine, BranchSchedule, DaySession } from '../../domain/sessions-of-day.ts';

/** نتيجة جدولة طلب التقييم: ما صار، وعدد الزيارات التي بقيت بلا يوم مثبَّت. */
export type ScheduleOutcome =
  | 'SWITCH_OFF'
  | 'NOTHING_TO_SCHEDULE'
  | 'LEFT_AS_IS'
  | 'SCHEDULED'
  | 'NO_ACTIVE_LINE'
  | 'PAST_DEADLINE'
  | 'PRE_CUTOVER_UNRESOLVED';

/** مدخلات جدولة طلب التقييم: هوية الزيارة ووقتا حدوثها وتسجيلها. */
export interface ScheduleRatingRequestInput {
  readonly companyId: string;
  readonly businessId: string;
  readonly customerId: string;
  readonly branchId: string;
  readonly occurredAt: Date;
  readonly recordedAt?: Date;
  readonly sessionId?: string;
  readonly requestDay?: string | null;
  readonly bootstrapCutoff?: Date;
}

/** منافذ جدولة طلب التقييم: كل ما يحتاجه use case ليقرأ الحالة ويكتب اليوم. */
export interface ScheduleRatingRequestPorts {
  readonly switch: RatingRequestsSwitchPort;
  readonly hours: BranchScheduleHoursPort;
  readonly daySessions: DaySessionsPort;
  readonly requests: RatingRequestRepository;
}

/** حالة يوم الطلب كما يجمعها المجدول: الزيارات النشطة ومواعيد كل فرع. */
export interface DayState {
  readonly sessions: readonly DaySession[];
  readonly placeByBranch: ReadonlyMap<string, BranchSchedule>;
  readonly lines: readonly ActiveLine[];
}

/** حسم يوم زيارة غير موسومة: يومها والطلب التاريخي الذي أثبت انتماءها إن وُجد. */
export interface ResolvedUnassignedDay {
  readonly day: string;
  readonly computedDay: string;
  readonly usedLegacyOvernight: boolean;
  readonly recordedAt?: Date | undefined;
}
