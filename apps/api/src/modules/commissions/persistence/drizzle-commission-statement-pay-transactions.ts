import {
  markCommissionStatementPaidResponse,
  type MarkCommissionStatementPaidResponse,
} from '@pospay/contracts';
import {
  IdempotencyKeyReusedError,
  runIdempotent,
  type IdGenerator,
  type TenantWrappers,
} from '@pospay/db';

import { CommissionStatementPayError } from '../domain/errors.ts';
import type {
  CommissionStatementPayTransactions,
  MarkStatementPaidOutcome,
} from '../ports/commission-statement-pay-transactions.port.ts';
import { createCommissionStatementPayScope, type CommissionStatementPayReaders } from './commission-statement-pay-scope.ts';
import { refuseAfterBusyClaim } from './refuse-after-busy-claim.ts';

const OPERATION = 'mark-statement-paid';

/**
 * يحوّل نتيجة الصرف الداخلية لشكل الرد العام وبيتحقق منه بعقد الشاشة.
 * الدالة بتتنداء جوّه معاملة الصرف نفسها، فأي فشل في التحقق بيلغي الصرف كله قبل الـ commit.
 *
 * @param outcome نتيجة الصرف اللي حسبها الـ domain
 * @returns رد تسجيل الصرف بعد التحقق منه
 */
function toPaidResponse(outcome: MarkStatementPaidOutcome): MarkCommissionStatementPaidResponse {
  return markCommissionStatementPaidResponse.parse({
    business_id: outcome.businessId,
    period: outcome.period,
    status: outcome.status,
    paid_by: outcome.paidBy,
    paid_at: outcome.paidAt,
    paid_on: outcome.paidOn,
    paid_method: outcome.paidMethod,
    paid_note: outcome.paidNote,
    paid_total: outcome.paidTotal,
    payments: outcome.payments.map((row) => ({
      employee_id: row.employeeId,
      exact_payable: row.exactPayable,
      paid_amount: row.paidAmount,
    })),
  });
}

export function createCommissionStatementPayTransactions(
  database: TenantWrappers,
  ids: IdGenerator,
  readers: CommissionStatementPayReaders,
): CommissionStatementPayTransactions {
  const transactions: CommissionStatementPayTransactions = {
    run: async (command, work) =>
      database.withTenant(
        command.companyId,
        async (tx) => {
          const scope = createCommissionStatementPayScope(tx, command, ids, readers);
          const assertAccess = async () => {
            const failure = await scope.recheckAccess();
            if (failure !== null) throw new CommissionStatementPayError(failure);
          };
          await assertAccess();
          const result = await runIdempotent(
            tx,
            {
              scope: 'COMPANY',
              operation: OPERATION,
              key: command.key,
              fingerprint: command.fingerprint,
            },
            // التحقق من شكل الرد جوه الـ handler بتاع runIdempotent: الرد المخزن للإعادة هو رد الشاشة نفسه.
            async () => ({ status: 200, body: toPaidResponse(await work(scope)) }),
          ).catch(async (error: unknown) => {
            // طلب مختلف على نفس المفتاح بعد الانتظار: الـ 403 الموحّد بيسبق تعارض المفتاح.
            if (error instanceof IdempotencyKeyReusedError) await assertAccess();
            throw error;
          });
          // الرد المخزّن ممكن يرجع بعد انتظار على نفس المفتاح، فالصلاحية بتتفحص تاني قبل ما نرجّعه.
          if (result.replayed) await assertAccess();
          // الجسم المخزن هو رد الشاشة بعد جولة jsonb، وهو اللي بيرجع زي ما هو في الإعادة.
          return result.body as MarkCommissionStatementPaidResponse;
        },
        { userId: command.userId },
      ),
  };
  return {
    run: (command, work) =>
      refuseAfterBusyClaim(
        database,
        command,
        () => transactions.run(command, work),
        (tx) => createCommissionStatementPayScope(tx, command, ids, readers),
        (failure) => new CommissionStatementPayError(failure),
      ),
  };
}
