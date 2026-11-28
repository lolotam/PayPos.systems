import { effectiveAlertRule } from '@pospay/domain';
import type { ClaimedEvent } from '@pospay/db';
import { safeDisplayName, t } from '@pospay/i18n';
import { expect, it } from 'vitest';
import { RequestDiscountSelfApprovalNotice } from '../../use-cases/request-discount-self-approval-notice/request-discount-self-approval-notice.ts';
import { onDiscountApprovedByPerformer } from '../handlers/on-discount-approved-by-performer.handler.ts';

const COMPANY = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const EVENT_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2c';
const DECISION_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2d';
const PROPOSAL_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2e';
const SERVICE_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2f';
const BUSINESS_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a30';
const BRANCH_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a31';
const LEDGER_ID = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a32';
const DECIDED_AT = '2026-10-21T10:00:00.000Z';

const legacyPayload = {
  schema_version: 1,
  business_id: BUSINESS_ID,
  branch_id: BRANCH_ID,
  decided_by: COMPANY,
  decider_label_en: 'Heba',
  decider_label_ar: 'هبة',
  decided_via: 'REMOTE',
  proposals: [
    {
      id: PROPOSAL_ID,
      service_id: SERVICE_ID,
      name_en: 'Colour',
      name_ar: 'صبغة',
      effective_bps: 3000,
    },
  ],
};

const bellEvent = {
  sourceEventId: EVENT_ID,
  companyId: COMPANY,
  businessId: BUSINESS_ID,
  branchId: BRANCH_ID,
  decidedBy: COMPANY,
  deciderLabelAr: 'هبة',
  deciderLabelEn: 'Heba',
  decidedVia: 'REMOTE',
  proposals: [
    {
      id: PROPOSAL_ID,
      serviceId: SERVICE_ID,
      nameAr: 'صبغة',
      nameEn: 'Colour',
      effectiveBps: 3000,
    },
  ],
};

function eventOf(payload: unknown): ClaimedEvent {
  return {
    companyId: COMPANY,
    id: EVENT_ID,
    aggregateType: 'discount_approval_decision',
    aggregateId: DECISION_ID,
    eventType: 'DiscountApprovedByPerformer',
    payload,
    attempt: 1,
  };
}

/** the use case is real; only its ports are fakes, so the mapped event is what the bell would read. */
function harness() {
  const seen: unknown[] = [];
  const useCase = new RequestDiscountSelfApprovalNotice(
    {
      recipients: {
        companyOpen: async () => false,
        roleRecipients: async () => [],
      },
      place: { branchPlace: async () => null },
      repository: {
        matchesProposals: async (event) => {
          seen.push(event);
          return true;
        },
        claim: async () => false,
      },
      outbox: { append: async () => undefined },
      rules: {
        rule: async () => effectiveAlertRule('DISCOUNT_SELF_APPROVED', null, null, true),
      },
    },
    { newId: () => LEDGER_ID },
    { now: () => new Date(DECIDED_AT) },
    {
      service: { ar: t('ar', 'serviceSessions.service'), en: t('en', 'serviceSessions.service') },
      branch: { ar: t('ar', 'inApp.generic_branch'), en: t('en', 'inApp.generic_branch') },
      approver: { ar: t('ar', 'inApp.editor_generic'), en: t('en', 'inApp.editor_generic') },
      safeName: safeDisplayName,
    },
  );
  return { seen, useCase };
}

it.each([
  { name: 'legacy', payload: legacyPayload },
  {
    name: 'expanded',
    payload: { ...legacyPayload, decision_id: DECISION_ID, decided_at: DECIDED_AT },
  },
])('maps the $name event to the same bell input', async ({ payload }) => {
  const { seen, useCase } = harness();
  await onDiscountApprovedByPerformer(useCase, eventOf(payload));
  expect(seen).toEqual([bellEvent]);
});

it('refuses a half-shaped event before the bell runs', async () => {
  const { seen, useCase } = harness();
  await expect(
    onDiscountApprovedByPerformer(useCase, eventOf({ ...legacyPayload, decision_id: DECISION_ID })),
  ).rejects.toThrow('DISCOUNT_SELF_APPROVAL_EVENT_INVALID');
  expect(seen).toEqual([]);
});
