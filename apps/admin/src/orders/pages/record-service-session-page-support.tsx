import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { t } from '@pospay/i18n';
import type { SessionServiceScope } from '../api/use-session-services';
import { createSessionAttemptJournal } from '../model/session-attempt-journal';
import { id, instant, scope } from '../model/session-recording-result.fixture';
import { RecordServiceSessionPage } from './record-service-session-page';

const sharedState = vi.hoisted(() => ({ locale: 'en' as 'ar' | 'en', get: vi.fn(), post: vi.fn() }));

/** طلبات الشاشة المشتركة بين مواصفات صفحة تسجيل الزيارة. */
export const state = sharedState;

vi.mock('@/shared/api/client', () => ({ apiClient: () => ({ GET: sharedState.get, POST: sharedState.post }) }));
vi.mock('@/shared/locale/locale-context', () => ({ useLocale: () => sharedState.locale }));

export const service = { id: id(5), name_ar: null, name_en: 'Synthetic service', price: '7.125', revision: 1 };
export const performer = { id: id(6), name_ar: null, name_en: 'Synthetic performer', employee_number: 7, not_clocked_in_warning: false, approved_leave_warning: false };
export const context = {
  generated_at: instant, business_timezone: 'Asia/Kuwait', recorder_membership_ids: [id(8)],
  recorder_membership_id: id(8), discount_limit: { source: 'PERSON' as const, bps: 1000 },
};
export const savedCustomer = { id: id(7), name: 'Synthetic customer', locale: 'en' as const, opted_out: false, phone: '***001' };
export const visitAt = '2026-10-12T21:30:00.000Z';

export function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

export function renderPage(user: SessionServiceScope = scope, client?: QueryClient) {
  const owner = client ?? new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = (next: SessionServiceScope = user) => (
    <QueryClientProvider client={owner}><RecordServiceSessionPage key={next.userId} scope={next} /></QueryClientProvider>
  );
  return { ...render(ui()), ui };
}

export async function chooseService() {
  await waitFor(() => expect(screen.getAllByLabelText(t('en', 'serviceSessions.service')).some((node) => node.querySelector(`option[value="${id(5)}"]`))).toBe(true));
  const select = screen.getAllByLabelText(t('en', 'serviceSessions.service')).find((node) => node.querySelector(`option[value="${id(5)}"]`));
  if (!(select instanceof HTMLSelectElement)) throw new Error('Missing service');
  fireEvent.change(select, { target: { value: id(5) } });
}

export async function choosePerformer(name = 'Synthetic performer (7)') {
  const label = t('en', 'serviceSessions.performerNumber').replace('{n}', '1');
  await screen.findByRole('option', { name });
  fireEvent.change(screen.getByLabelText(label), { target: { value: id(6) } });
}

export async function fillVisit(performerName = 'Synthetic performer (7)') {
  await screen.findByLabelText(t('en', 'serviceSessions.name'));
  for (const [key, value] of [['name', 'Synthetic customer'], ['callingCode', '999'], ['phone', '00000001']] as const) {
    fireEvent.change(screen.getByLabelText(t('en', `serviceSessions.${key}`)), { target: { value } });
  }
  fireEvent.click(screen.getByRole('button', { name: t('en', 'serviceSessions.findOrCreate') }));
  expect(await screen.findByText('***001')).toBeTruthy();
  await chooseService();
  await choosePerformer(performerName);
  await waitFor(() => expect((screen.getByLabelText(t('en', 'serviceSessions.recorderMembership')) as HTMLSelectElement).value).toBe(id(8)));
}

export function contextReads() {
  return state.get.mock.calls.filter((call) => String(call[0]).endsWith('/recording-context')).length;
}

export function performerInstant() {
  const reads = state.get.mock.calls.filter((entry) => String(entry[0]).endsWith('/performer-options'));
  return (reads.at(-1)?.[1] as { params?: { query?: { occurred_at?: string } } } | undefined)?.params?.query?.occurred_at;
}

export function queryOf(init: unknown) {
  return (init as { params?: { query?: Record<string, string | undefined> } } | undefined)?.params?.query ?? {};
}

/** استجابة معلّقة: بتتفتح بس لما الطلب يبدأ فعلاً، عشان نثبت إن الطلبين طالعين في نفس الوقت. */
export function gate() {
  let open!: (value: unknown) => void;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

beforeEach(() => { state.locale = 'en'; setOnline(true); });

afterEach(() => {
  const cleaner = createSessionAttemptJournal(scope, { now: () => Date.now(), newId: () => id(90) });
  cleaner.changeScope(null);
  cleaner.dispose();
  sessionStorage.clear();
  state.get.mockReset();
  state.post.mockReset();
  Reflect.deleteProperty(navigator, 'onLine');
  vi.restoreAllMocks();
  // TanStack بيسمع حدث الاتصال بس وهو عنده مشتركين؛ اختبار انتهى أوفلاين ممكن يسيبه فاكر إنه مقطوع للاختبار اللي بعده.
  onlineManager.setOnline(true);
});
