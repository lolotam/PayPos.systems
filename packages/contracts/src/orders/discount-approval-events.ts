import { z } from 'zod';
import { discountApprovalRequestedRecipient, discountSelfApprovedRecipient } from '../in-app-notifications.js';
import { id as sharedId } from '../scalars/id.js';
import { withTeamAlertChannels } from '../team-alert-recipients.js';
import { timestamp } from '../scalars/timestamp.js';

const id = sharedId.toLowerCase();
const serviceName = z.strictObject({ service_id: id, name_en: z.string().min(1).max(255), name_ar: z.string().min(1).max(255).nullable() });

/**
 * حدث واحد لكل طلب محفوظ، في معاملة الطلب نفسها؛ يحمل أسماء الخدمات من لقطات الطلب حتى لا يقرأ مستهلك الجرس الكتالوج.
 * لا اسم عميل ولا هاتف ولا شروط الخصم: الجرس يعرض الفرع والخدمة وأعلى نسبة وعدد السطور فقط (FR-024).
 */
export const discountApprovalRequested = z.strictObject({
  schema_version: z.literal(1),
  request_id: id,
  business_id: id,
  branch_id: id,
  requested_by: id,
  line_count: z.number().int().min(1).max(20),
  max_effective_bps: z.number().int().min(1).max(10000),
  // مميّزة بـ service_id وبترتيب أول ظهور في سطور الطلب.
  services: z.array(serviceName).min(1).max(20),
  occurred_at: timestamp,
}).refine((event) =>
  event.services.length <= event.line_count
  && new Set(event.services.map((service) => service.service_id)).size === event.services.length,
).meta({ id: 'DiscountApprovalRequested' });
export type DiscountApprovalRequested = z.infer<typeof discountApprovalRequested>;

/**
 * حدث مستقل لأن notifications لا تعرف المستلمين؛ عامل orders يلحقه بعد حجز دفتر الطلب (request_id)، مجموعة ≤ 100.
 * المستلمون كل من يملك approve:discounts:branch فعليًا على الفرع ما عدا الطالبة (PP-15.2)، لا قاعدة المديرين في ADR-0037.
 */
export const discountApprovalNoticeRequested = z.strictObject({
  schema_version: z.literal(1),
  request_id: id,
  business_id: id,
  branch_id: id,
  notification_recipients: z
    .array(discountApprovalRequestedRecipient.extend({ locale: z.literal('ar') }))
    .min(1)
    .max(100),
}).meta({ id: 'DiscountApprovalNoticeRequested' });
export type DiscountApprovalNoticeRequested = z.infer<typeof discountApprovalNoticeRequested>;

/** سطر الموافقة الموسوم: لقطة الخدمة والنسبة وقت القرار؛ يُعاد استخدامه في عقد الكتابة وعقد القراءة. */
const approvedProposal = z.strictObject({
  id, ...serviceName.shape, effective_bps: z.number().int().min(1).max(10000),
});

/** حقول القرار المجمّدة: مكان القرار وتسمية الموافِق وقناته؛ مشتركة بين عقد الكتابة وعقد القراءة. */
const decisionFields = {
  business_id: id,
  branch_id: id,
  decided_by: id,
  // لقطة تسمية الموافِق وقت القرار (اسمه أو اسم دوره، editorLabel)، فالجرس لا يقرأ identity ولا staff.
  decider_label_en: z.string().min(1).max(255),
  decider_label_ar: z.string().min(1).max(255),
  decided_via: z.enum(['PIN', 'REMOTE']),
};

/**
 * DA-Q3 (وليد، 2026-10-21؛ spec 057 D-19): حدث واحد لكل معاملة موافقة فيها مقترح واحد على الأقل approver_is_performer
 * (لقطة وقت الطلب ∪ الربط الحالي)؛ proposals هي المقترحات الموسومة فقط. الرفض والموافقة بلا وسم لا يُصدرانه.
 * عقد الكتابة (مرحلة الكاتب): `decision_id` هو مفتاح القرار الثابت — معرّف أول اقتراح موسوم بترتيب `uuid` القانوني،
 * أي ترتيب `ORDER BY id` في القاعدة — و`decided_at` هو وقت القرار المحفوظ في نفس المعاملة؛ بهما للـ outbox
 * مفتاح قرار ثابت بدل الاعتماد على معرّف الصف (issue #481).
 */
export const discountApprovedByPerformer = z.strictObject({
  schema_version: z.literal(1),
  decision_id: id,
  ...decisionFields,
  decided_at: timestamp,
  proposals: z.array(approvedProposal).min(1).max(20),
}).refine((event) => new Set(event.proposals.map((proposal) => proposal.id)).size === event.proposals.length)
  .meta({ id: 'DiscountApprovedByPerformer' });
export type DiscountApprovedByPerformer = z.infer<typeof discountApprovedByPerformer>;

/**
 * قارئ حدث الموافقة في العامل: يقبل الشكل القديم بلا مفاتيح القرار، والشكل الموسّع الذي يضيف
 * decision_id وdecided_at معًا، فرفض نصف الشكل ومعرّفًا مكررًا وحقلًا مجهولًا.
 * عقد قراءةٍ لا يُسجَّل في OpenAPI: الكتابة في الـ API هي المرجع، وهذا العقد لا يغيّرها.
 */
export const discountApprovedByPerformerConsumer = z.strictObject({
  schema_version: z.literal(1),
  decision_id: id.optional(),
  ...decisionFields,
  decided_at: timestamp.optional(),
  proposals: z.array(approvedProposal).min(1).max(20),
}).refine((event) =>
  new Set(event.proposals.map((proposal) => proposal.id)).size === event.proposals.length
  && (event.decision_id === undefined) === (event.decided_at === undefined),
);
export type DiscountApprovedByPerformerConsumer = z.infer<typeof discountApprovedByPerformerConsumer>;

/** جرس المالك (D-19) في مجموعات ≤ 100: كل عضوية owner نشطة تغطي الفرع، والموافِق غير مستبعد (ED-Q10). */
export const discountSelfApprovalNoticeRequested = z.strictObject({
  schema_version: z.literal(1),
  business_id: id,
  branch_id: id,
  proposal_ids: z.array(id).min(1).max(20),
  notification_recipients: z
    .array(
      withTeamAlertChannels(
        discountSelfApprovedRecipient.extend({ locale: z.literal('ar') }),
        'discount_self_approved',
      ),
    )
    .min(1)
    .max(100),
}).meta({ id: 'DiscountSelfApprovalNoticeRequested' });
export type DiscountSelfApprovalNoticeRequested = z.infer<typeof discountSelfApprovalNoticeRequested>;

export const discountApprovalEventSchemas = [discountApprovalRequested, discountApprovalNoticeRequested,
  discountApprovedByPerformer, discountSelfApprovalNoticeRequested];
