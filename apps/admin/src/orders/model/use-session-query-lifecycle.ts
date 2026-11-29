'use client';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionServiceScope } from '../api/use-session-services';

const SESSION_QUERY_PREFIXES = new Set([
  'session-recording-context',
  'session-performer-context',
  'session-performer-facts',
  'session-performers',
  'session-services',
  'own-recordings',
  'branch-day-sessions',
  'service-line-edits',
  'service-session-capabilities',
  'service-line-cancellations',
  'service-line-performer-changes',
  'session-tips',
]);

function sessionQueriesOf({ companyId, businessId, branchId, userId }: SessionServiceScope) {
  return ({ queryKey: [prefix, company, business, branch, user] }: Query) =>
    SESSION_QUERY_PREFIXES.has(String(prefix)) &&
    company === companyId &&
    business === businessId &&
    branch === branchId &&
    user === userId;
}

// القراءة الموثوقة بتتعرف بلحظة الخادم اللي رجعت مع الاستجابة الجديدة، مش بمجرد رجوع الاتصال:
// بين الانقطاع والاستجابة الجديدة اللحظة القديمة ما تتفحّشش كأنها جديدة؛
// ولو القراءة اترفضت، الطلب بيفضل معلّق لحد ما القراءة الجاية تنجح فترسّي المرساة من وقتها.
function useFreshContextReads(contextGeneratedAt: string | undefined) {
  const [epoch, setEpoch] = useState(0);
  const trustedReads = useRef(0);
  const seen = useRef<string | undefined>(undefined);
  const request = useCallback(() => { trustedReads.current += 1; }, []);
  useEffect(() => {
    if (contextGeneratedAt === undefined || contextGeneratedAt === seen.current) return;
    seen.current = contextGeneratedAt;
    if (trustedReads.current === 0) return;
    trustedReads.current = 0;
    setEpoch((value) => value + 1);
  }, [contextGeneratedAt]);
  return { epoch, request };
}

// قراءات الشاشة (الصلاحية والحد والأسعار وحقائق المؤديات) بتتخزن 30 ثانية، والسياق المؤرخ للأبد.
// تغيير الهوية أو النطاق بيعيد تركيب الشاشة، فبيات النطاق القديم بتتشال عشان الرجوع ليه يتراجع من السيرفر؛
// ورجوع الاتصال بعد انقطاع حقيقي (false → true) بيعلّمها قديمة عشان اللي اتغير وقت الانقطاع يتقري تاني.
export type SessionQueryLifecycle = {
  /** يزيد مع كل قراءة سياق موثوقة: بعد رجوع اتصال حقيقي أو بعد تحديث صريح للنطاق. */
  freshContextEpoch: number;
  /** يطلب إن القراءة الجاية للسياق تُحسب قراءة موثوقة. */
  requestFreshContext: () => void;
};

export function useSessionQueryLifecycle(scope: SessionServiceScope, connectivity: boolean | null, contextGeneratedAt?: string): SessionQueryLifecycle {
  const client = useQueryClient();
  const { companyId, businessId, branchId, userId } = scope;
  const previous = useRef(connectivity);
  const fresh = useFreshContextReads(contextGeneratedAt);
  useEffect(
    () => () => {
      client.removeQueries({
        predicate: sessionQueriesOf({ companyId, businessId, branchId, userId }),
      });
    },
    [client, companyId, businessId, branchId, userId],
  );
  useEffect(() => {
    const reconnected = previous.current === false && connectivity === true;
    previous.current = connectivity;
    if (!reconnected) return;
    fresh.request();
    void client.invalidateQueries({
      predicate: sessionQueriesOf({ companyId, businessId, branchId, userId }),
    });
  }, [client, connectivity, companyId, businessId, branchId, userId]);
  return { freshContextEpoch: fresh.epoch, requestFreshContext: fresh.request };
}
