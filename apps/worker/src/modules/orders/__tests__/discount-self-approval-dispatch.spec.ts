import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  discountSelfApprovalFixture,
  type DiscountSelfApprovalFixture,
} from './discount-self-approval-notice.fixture.ts';

let queued: DiscountSelfApprovalFixture;
beforeAll(async () => {
  queued = await discountSelfApprovalFixture();
});
afterAll(async () => {
  await queued?.close();
});

it('publishes both queued self-approval event shapes and rings the owner bell for each', async () => {
  const scope = await queued.otherScope();
  const legacy = await queued.selfApproval({ scope, eventShape: 'legacy' });
  const expanded = await queued.selfApproval({ scope, eventShape: 'expanded' });
  const claimedPayloads = new Map<string, unknown>();

  const dispatched = await queued.dispatcher.dispatchBatch(2, (event) => {
    claimedPayloads.set(event.id, event.payload);
    return queued.deliver(event);
  });

  expect(dispatched).toBe(2);
  const legacyPayload = claimedPayloads.get(legacy.event.id);
  expect(legacyPayload).toEqual(legacy.event.payload);
  expect(legacyPayload).not.toHaveProperty('decision_id');
  expect(legacyPayload).not.toHaveProperty('decided_at');
  const expandedPayload = claimedPayloads.get(expanded.event.id);
  expect(expandedPayload).toEqual(expanded.event.payload);
  expect(expandedPayload).toMatchObject({
    decision_id: expect.any(String),
    decided_at: queued.at.toISOString(),
  });

  for (const { event } of [legacy, expanded]) {
    const [source] = await queued.owner`SELECT published_at, attempts FROM outbox
      WHERE company_id=${event.companyId} AND id=${event.id}`;
    expect(source).toMatchObject({ published_at: expect.any(Date), attempts: 1 });
    expect(await queued.consumed(event.id)).toHaveLength(1);
    expect(await queued.notices(event.id)).toMatchObject([{ recipient_count: 1 }]);
    expect(await queued.bells(event.id)).toHaveLength(1);
  }
});
