import type {
  ActiveLine,
  AssignedRequestDayResult,
} from '../domain/sessions-of-day.ts';

/** نطاق مجمد يمنع اختلاط كتابات حية جديدة بصفحات الـ bootstrap. */
export interface BootstrapRange {
  readonly cutoff: Date;
  readonly maxSessionId: string;
  readonly recordedAtOrBefore: Date;
}

/** صف زيارة مختصر يكفي لتغذية مسار الجدولة الحي نفسه أثناء الـ bootstrap. */
export interface BootstrapSession {
  readonly sessionId: string;
  readonly businessId: string;
  readonly customerId: string;
  readonly branchId: string;
  readonly occurredAt: Date;
  readonly recordedAt?: Date | undefined;
  readonly requestDay?: string | null;
}

/** حالة يوم طلب التقييم المحفوظ على الزيارة: يومها إن ثبت، وكونها من كوكورت ما قبل القطع. */
export interface SessionRequestDayState {
  /** يوم الطلب المحفوظ على الزيارة أو null قبل تثبيته. */
  readonly requestDay: string | null;
  /** true عندما تكون الزيارة من الكوكورت الذي سبق القطع فلا يُشتق لها يوم بعدها. */
  readonly preCutover: boolean;
}

/** حالة الزيارات الموجودة في orders، وتصل بحقن callback حتى لا يستوردها customers. */
export interface DaySessionsPort<Transaction = unknown> {
  /**
   * يرجع البنود النشطة ومنفذيها في نافذة اليوم لإعادة حساب الجدولة والإسناد من المصدر.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارات
   * @param businessId النشاط المطلوب
   * @param customerId العميل صاحب الزيارات
   * @param fromInstant بداية النافذة الشاملة
   * @param toInstant نهاية النافذة غير الشاملة
   * @returns البنود النشطة داخل النافذة
   */
  activeLines(
    tx: Transaction,
    companyId: string,
    businessId: string,
    customerId: string,
    fromInstant: Date,
    toInstant: Date,
  ): Promise<readonly ActiveLine[]>;
  /**
   * يقرأ حالة يوم طلب التقييم المحفوظ للزيارة: يومها إن ثبت، وكونها من كوكورت ما قبل القطع.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارة
   * @param businessId النشاط المطلوب
   * @param sessionId معرّف الزيارة
   * @returns حالة الزيارة المحفوظة أو null عند غياب الزيارة
   */
  readRequestDayState?(
    tx: Transaction,
    companyId: string,
    businessId: string,
    sessionId: string,
  ): Promise<SessionRequestDayState | null>;
  /**
   * يقرأ لحظة تسجيل الزيارة الأصلية من سجل الزيارات لتفادي الاعتماد على وقت تعديل أو إضافة لاحقة للبنود.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارة
   * @param businessId النشاط المطلوب
   * @param sessionId معرّف الزيارة
   * @returns لحظة تسجيل الزيارة الأصلية أو null عند عدم العثور على الزيارة
   */
  readRecordedAt?(
    tx: Transaction,
    companyId: string,
    businessId: string,
    sessionId: string,
  ): Promise<Date | null>;
  /**
   * يحفظ يوم طلب التقييم للزيارة أول مرة مع حد التسجيل الموثوق لفرعها، في كتابة واحدة ذرّية،
   * ويُعيد القيم المحفوظة فعلاً عند الاستدعاءات اللاحقة.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارة
   * @param businessId النشاط المطلوب
   * @param sessionId معرّف الزيارة
   * @param requestDay يوم الطلب المحسوب لأول مرة بصيغة YYYY-MM-DD
   * @param recordedCutoff حد التسجيل الموثوق لفرع الزيارة أو null بلا إغلاق معروف
   * @returns القيم المحفوظة على الزيارة، أو `PRE_CUTOVER_UNRESOLVED` إن كانت الزيارة من كوكورت
   *   ما قبل القطع بلا يوم مثبَّت فلا يُكتب لها يوم
   */
  assignRequestDay?(
    tx: Transaction,
    companyId: string,
    businessId: string,
    sessionId: string,
    requestDay: string,
    recordedCutoff: Date | null,
  ): Promise<AssignedRequestDayResult>;
  /**
   * يرجع صفحة keyset من كل زيارات النطاق المجمد؛ الجدولة تفحص البنود النشطة عشان الإلغاء ما يغيّرش عدّ التغطية.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارات
   * @param range النطاق المجمد للقراءة
   * @param afterSessionId آخر معرف في الصفحة السابقة أو null للبداية
   * @param limit الحد الأقصى لعدد الصفوف
   * @returns صفحة الزيارات المختصرة
   */
  sessionsSince(
    tx: Transaction,
    companyId: string,
    range: BootstrapRange,
    afterSessionId: string | null,
    limit: number,
  ): Promise<readonly BootstrapSession[]>;
  /**
   * يرجع عدد الزيارات المشمولة بالنطاق للتحقق من تغطية الـ bootstrap.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارات
   * @param range النطاق المجمد للقراءة
   * @returns عدد الزيارات المشمولة
   */
  countSince(tx: Transaction, companyId: string, range: BootstrapRange): Promise<number>;
  /**
   * يرجع أعلى معرف زيارة لتجميد نطاق الـ bootstrap قبل أول صفحة.
   *
   * @param tx معاملة المستأجر
   * @param companyId الشركة المالكة للزيارات
   * @returns أعلى session_id أو null عندما لا توجد زيارات
   */
  watermark(tx: Transaction, companyId: string): Promise<string | null>;
}
