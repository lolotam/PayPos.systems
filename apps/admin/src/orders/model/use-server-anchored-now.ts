'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

function anchorInstant(generatedAt: string, startedAt: number): string {
  const baseMs = Date.parse(generatedAt);
  if (!Number.isFinite(baseMs)) return generatedAt;
  return new Date(baseMs + Math.max(0, performance.now() - startedAt)).toISOString();
}

interface AnchoredClock<T> {
  source: string;
  startedAt: number;
  key: unknown;
  value: T;
}

/**
 * يشتق قيمة متغيرة من ساعة الخادم بدل ساعة الجهاز، حتى تتفق حقول الزيارة على الوقت والتاريخ المحليين.
 * الاحتفاظ بالقيمة المشتقة السابقة يمنع تحديث الشاشة كل ثانية عندما لا تتغير النتيجة المرئية، كما يُعاد
 * حساب القيمة فوراً عند تغيّر المفتاح الاختياري بالاعتماد على اللحظة الحيّة المربوطة بساعة الخادم.
 *
 * @param generatedAt اللحظة التي أنشأ عندها الخادم سياق التسجيل
 * @param project دالة نقية تشتق القيمة المطلوبة من اللحظة الحالية
 * @param key مفتاح اختياري يُعيد تقييم اللحظة المربوطة فوراً عند تغيّره بين دورتي المؤقّت
 * @returns القيمة المشتقة من ساعة الخادم بعد إضافة الزمن المنقضي في المتصفح
 */
export function useServerAnchoredValue<T>(
  generatedAt: string,
  project: (instant: string) => T,
  key?: unknown,
): T {
  // المسقِط والمصدر والمفتاح يُنشرون معاً بعد الالتزام مباشرة (قبل أي مؤقّت)، فنبضة تصل بين الالتزام
  // والتأثير المتأخر لا تخزّن إسقاط المسودة السابقة تحت مفتاح المسودة الجديدة.
  const committedRef = useRef({ project, source: generatedAt, key });
  const [clock, setClock] = useState<AnchoredClock<T>>(() => {
    const startedAt = performance.now();
    return {
      source: generatedAt,
      startedAt,
      key,
      value: project(anchorInstant(generatedAt, startedAt)),
    };
  });
  let active = clock;
  if (clock.source !== generatedAt || !Object.is(clock.key, key)) {
    const startedAt = clock.source === generatedAt ? clock.startedAt : performance.now();
    active = {
      source: generatedAt,
      startedAt,
      key,
      value: project(anchorInstant(generatedAt, startedAt)),
    };
    setClock(active);
  }
  useLayoutEffect(() => {
    committedRef.current = { project, source: generatedAt, key };
  });
  useEffect(() => {
    const timer = setInterval(() => {
      const committed = committedRef.current;
      if (committed.source !== generatedAt) return;
      setClock((current) => {
        if (current.source !== committed.source || !Object.is(current.key, committed.key)) {
          return current;
        }
        const value = committed.project(anchorInstant(generatedAt, current.startedAt));
        return Object.is(current.value, value) ? current : { ...current, value };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [generatedAt]);
  return active.value;
}

interface PinnedInstant {
  scopeKey: string;
  reseedKey: unknown;
  source: string;
  sourceAt: number;
  instant: string;
}

/**
 * يثبّت لحظة الخادم لزيارة جارية، عشان مراقب جديد أو تغيير مسجّل أو رجوع التركيز ما يزيحش مرساة القراءات.
 * التثبيت بيتصفّر بتبديل النطاق أو بطلب تثبيت جديد (زيارة جديدة، أو قراءة سياق موثوقة بعد رجوع اتصال حقيقي)؛
 * التثبيت الجديد بياخد ساعة الخادم الحيّة: لحظة الخادم الأخيرة مضاف ليها الزمن المنقضي في المتصفح.
 * القراءة العادية من الخادم (رجوع التركيز أو تغيير العضوية) ما بتفكّش التثبيت، بس بتحدّث نافذة ساعة المصدر بتاعتها.
 *
 * @param generatedAt اللحظة التي أنشأ عندها الخادم السياق
 * @param scopeKey    مفتاح النطاق؛ تغيّره بيعيد التثبيت من أول استجابة
 * @param reseedKey   مفتاح طلب إعادة التثبيت؛ تغيّره بيعيد التثبيت من ساعة الخادم الحيّة
 * @returns اللحظة المثبّتة
 */
export function usePinnedServerInstant(generatedAt: string, scopeKey: string, reseedKey: unknown): string {
  const [pinned, setPinned] = useState<PinnedInstant>(() => {
    const sourceAt = performance.now();
    return { scopeKey, reseedKey, source: generatedAt, sourceAt, instant: generatedAt };
  });
  let active = pinned;
  const scopeChanged = pinned.scopeKey !== scopeKey;
  const reseed = scopeChanged || !Object.is(pinned.reseedKey, reseedKey);
  const sourceChanged = scopeChanged || pinned.source !== generatedAt;
  if (sourceChanged || reseed) {
    // اللحظة الجديدة من الخادم بتفتح نافذة ساعة جديدة؛ التثبيت نفسه ما بيتغيّرش إلا بطلب صريح.
    const sourceAt = sourceChanged ? performance.now() : pinned.sourceAt;
    const instant = sourceChanged ? generatedAt : anchorInstant(generatedAt, sourceAt);
    active = { scopeKey, reseedKey, source: generatedAt, sourceAt,
      instant: reseed ? instant : pinned.instant };
    setPinned(active);
  }
  return active.instant;
}
