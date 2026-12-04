import { assignSessionRequestDay } from './persistence/session-request-day.writer.ts';
import {
  listActiveLinesOfCustomer,
  readSessionRecordedAt,
  readSessionRequestDayState,
} from './queries/day-sessions.query.ts';
import {
  countSessionsSince,
  latestSessionWatermark,
  listSessionsSince,
} from './queries/day-sessions-since.query.ts';

export {
  createLateServiceSessionNoticeConsumer,
  createLineCancelNoticeConsumer,
  createPackageRefundNoticeConsumer,
  createPerformersChangeNoticeConsumer,
  createPriceEditNoticeConsumer,
  createDiscountApprovalNoticeConsumer,
  createDiscountSelfApprovalNoticeConsumer,
} from './orders.module.ts';

export const daySessionsReader = {
  activeLines: listActiveLinesOfCustomer,
  readRequestDayState: readSessionRequestDayState,
  readRecordedAt: readSessionRecordedAt,
  assignRequestDay: assignSessionRequestDay,
  sessionsSince: listSessionsSince,
  countSince: countSessionsSince,
  watermark: latestSessionWatermark,
};

export { startPackagePreviewWorker } from './orders.module.ts';
export { startPackageSaleWorker } from './orders.module.ts';
export { startPackageImportCommitWorker } from './orders.module.ts';
export type { PackageRecoveryTarget } from './package-recovery.wiring.ts';
export { readCurrentSessionTips } from './queries/current-session-tips.reader.ts';
export { createSessionTipsAfterBoundReader } from './queries/session-tips-after-bound.reader.ts';
export {
  readServiceLineCoveragePage,
  serviceLineCoverageStatement,
} from './queries/service-line-coverage.reader.ts';
export {
  listCurrentPackageSales,
  packageSaleCoverageStatement,
} from './queries/package-sale-coverage.reader.ts';
