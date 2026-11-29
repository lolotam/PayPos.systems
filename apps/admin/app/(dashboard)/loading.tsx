'use client';

import { t } from '@pospay/i18n';
import { EmptyState, LoaderCircle } from '@pospay/ui';

import { useLocale } from '@/shared/locale/locale-context';

/**
 * بديل المسار أثناء تحميله: بيتعرض جوه إطار الصفحة الحالي، فالشريط والتنقّل بيفضلوا مكانهم.
 * الكتل الرمادية زخرفية ومخفية عن قارئ الشاشة؛ الكلام الوحيد اللي بيقول للمستخدم إن في تحميل.
 */
export default function DashboardLoading() {
  const locale = useLocale();
  return (
    <div className="grid gap-4">
      <EmptyState
        role="status"
        icon={<LoaderCircle className="animate-spin motion-reduce:animate-none" />}
        title={t(locale, 'admin.loading')}
      />
      <div aria-hidden="true" className="grid gap-3">
        <div className="h-4 w-40 rounded-interactive bg-muted animate-pulse motion-reduce:animate-none" />
        <div className="h-32 w-full rounded-card bg-muted animate-pulse motion-reduce:animate-none" />
      </div>
    </div>
  );
}
