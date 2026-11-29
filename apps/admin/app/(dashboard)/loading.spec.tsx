import { t } from '@pospay/i18n';
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';

import { LocaleProvider } from '@/shared/locale/locale-context';

import DashboardLoading from './loading';

function loading(locale: 'ar' | 'en') {
  return (
    <LocaleProvider locale={locale} setLocale={() => undefined}>
      <DashboardLoading />
    </LocaleProvider>
  );
}

it('shows the loading label of the current locale and keeps the placeholders decorative', () => {
  const view = render(loading('en'));
  expect(screen.getByRole('status').textContent).toBe(t('en', 'admin.loading'));
  const decorative = Array.from(view.container.querySelectorAll('[aria-hidden="true"]')).filter((node) => node.querySelector('div'));
  expect(decorative.length).toBeGreaterThan(0);
  const animated = Array.from(view.container.querySelectorAll('[class*="animate-"]'));
  expect(animated.length).toBeGreaterThan(0);
  expect(animated.every((node) => (node.getAttribute('class') ?? '').includes('motion-reduce:animate-none'))).toBe(true);
  // البديل بيتعرض جوه الإطار الحالي، فما ينشئش إطار ولا صفحة جديدة من نفسه.
  expect(view.container.querySelector('main')).toBeNull();
  view.rerender(loading('ar'));
  expect(screen.getByRole('status').textContent).toBe(t('ar', 'admin.loading'));
});
