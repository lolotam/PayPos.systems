import { formatInstant, t } from '@pospay/i18n';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { id, response, scope } from '../model/session-recording-result.fixture';
import {
  choosePerformer, context, fillVisit, gate, performerInstant, queryOf,
  renderPage, savedCustomer, service, setOnline, state,
} from './record-service-session-page.fixture';

const midnightInstant = '2026-10-12T20:59:50.000Z';
const afterMidnightInstant = '2026-10-12T21:00:20.000Z';
const freshInstant = '2026-10-13T09:00:00.000Z';
const nightPerformer = { id: id(6), name_ar: null, name_en: 'Night performer', employee_number: 7, not_clocked_in_warning: true, approved_leave_warning: false };
const dayPerformer = { id: id(16), name_ar: null, name_en: 'Day performer', employee_number: 8, not_clocked_in_warning: false, approved_leave_warning: false };

it.each(['explicit', 'now'])('refreshes performer options after midnight with %s selected', async (mode) => {
  let elapsed = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  state.get.mockImplementation((path: string, init: unknown) => {
    if (path.endsWith('/recording-context')) {
      return Promise.resolve({ data: { ...context, generated_at: midnightInstant } });
    }
    const performer = queryOf(init).occurred_at === afterMidnightInstant ? dayPerformer : nightPerformer;
    return Promise.resolve({ data: { items: [path.endsWith('/performer-options') ? performer : service], next_cursor: null } });
  });
  renderPage();
  expect(await screen.findByRole('option', { name: 'Night performer (7)' })).toBeTruthy();
  if (mode === 'explicit') {
    fireEvent.change(screen.getByLabelText(t('en', 'serviceSessions.occurredAt')), {
      target: { value: '2026-10-12T23:55:00' },
    });
    await waitFor(() => expect(performerInstant()).toBe('2026-10-12T20:55:00.000Z'));
  }
  elapsed = 30_000;
  fireEvent.click(screen.getByRole('button', { name: t('en', 'serviceSessions.useNow') }));
  expect(await screen.findByRole('option', { name: 'Day performer (8)' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Night performer (7)' })).toBeNull();
});

it('re-anchors a second visit on the live server clock without remounting the screen', async () => {
  let elapsed = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  const savedVisit = { ...response, outcome: 'COMPLETE' as const, rejected_lines: [], session: { ...response.session, occurred_at: midnightInstant } };
  state.get.mockImplementation((path: string, init: unknown) => {
    if (String(path).endsWith('/recording-context')) return Promise.resolve({ data: { ...context, generated_at: midnightInstant } });
    if (String(path).endsWith('/performer-options')) {
      const at = queryOf(init).occurred_at ?? '';
      // الخادم بيختار المؤدين حسب اللحظة المرساة: قبل نص الليل وبعده.
      return Promise.resolve({ data: { items: [at < '2026-10-12T21:00:00.000Z' ? nightPerformer : dayPerformer], next_cursor: null } });
    }
    return Promise.resolve({ data: { items: [service], next_cursor: null } });
  });
  state.post.mockImplementation((path: string) => String(path).endsWith('/find-or-create')
    ? Promise.resolve({ data: savedCustomer })
    : Promise.resolve({ data: savedVisit, response: { status: 201 } }));
  renderPage();
  await fillVisit('Night performer (7)');
  const heading = screen.getByRole('heading', { name: t('en', 'serviceSessions.title') });
  expect(performerInstant()).toBe(midnightInstant);
  fireEvent.click(screen.getByRole('button', { name: t('en', 'serviceSessions.save') }));
  expect(await screen.findByRole('button', { name: t('en', 'serviceSessions.newVisit') })).toBeTruthy();
  elapsed = 30_000;
  fireEvent.click(screen.getByRole('button', { name: t('en', 'serviceSessions.newVisit') }));
  // الزيارة التانية بترسّي مرساة جديدة من ساعة الخادم الحيّة، والشاشة ما اتركّبتش من جديد.
  expect(await screen.findByRole('option', { name: 'Day performer (8)' })).toBeTruthy();
  expect(screen.queryByRole('option', { name: 'Night performer (7)' })).toBeNull();
  expect(performerInstant()).toBe(afterMidnightInstant);
  expect(screen.getByRole('heading', { name: t('en', 'serviceSessions.title') })).toBe(heading);
});

it('re-anchors the performers on the fresh context after a real reconnect', async () => {
  let elapsed = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  const fresh = gate();
  let contextCalls = 0;
  state.get.mockImplementation((path: string, init: unknown) => {
    if (String(path).endsWith('/recording-context')) {
      if (queryOf(init).recorder_membership_id) return Promise.resolve({ data: { ...context, generated_at: context.generated_at } });
      contextCalls += 1;
      if (contextCalls === 1) return Promise.resolve({ data: { ...context, generated_at: context.generated_at } });
      return fresh.promise;
    }
    if (String(path).endsWith('/performer-options')) {
      const at = queryOf(init).occurred_at ?? '';
      return Promise.resolve({ data: { items: at === freshInstant ? [nightPerformer, dayPerformer] : [nightPerformer], next_cursor: null } });
    }
    return Promise.resolve({ data: { items: [service], next_cursor: null } });
  });
  renderPage(scope, new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } } }));
  await choosePerformer('Night performer (7)');
  await waitFor(() => expect((screen.getByLabelText(t('en', 'serviceSessions.recorderMembership')) as HTMLSelectElement).value).toBe(id(8)));
  expect(performerInstant()).toBe(context.generated_at);
  expect(screen.queryByRole('option', { name: 'Day performer (8)' })).toBeNull();
  setOnline(false);
  expect(await screen.findByText(t('en', 'serviceSessions.offline'))).toBeTruthy();
  elapsed = 5000;
  setOnline(true);
  await waitFor(() => expect(contextCalls).toBeGreaterThan(1));
  // قبل ما الاستجابة الجديدة توصل، المرساة ما بتفتحش من جديد: اللحظة القديمة ما بتتعتبرش جديدة.
  expect(performerInstant()).toBe(context.generated_at);
  fresh.open({ data: { ...context, generated_at: freshInstant } });
  await waitFor(() => expect(performerInstant()).toBe(freshInstant));
  expect(await screen.findByRole('option', { name: 'Day performer (8)' })).toBeTruthy();
  const shown = formatInstant(new Date(freshInstant), 'en', 'Asia/Kuwait');
  const warning = await screen.findByText((_content, element) => element?.tagName === 'P'
    && (element.textContent ?? '').includes('Night performer'));
  expect(warning.textContent).toContain(shown);
});
