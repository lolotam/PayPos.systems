import { act, cleanup, render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useServerAnchoredValue } from './use-server-anchored-now';

const GENERATED_AT = '2026-10-15T20:59:50.000Z';
const clockTicks = new Map<unknown, () => void>();

beforeEach(() => {
  const realSetInterval = globalThis.setInterval.bind(globalThis);
  const realClearInterval = globalThis.clearInterval.bind(globalThis);
  let nextHandle = 20_000;
  vi.spyOn(globalThis, 'setInterval').mockImplementation(((
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ) => {
    if (timeout !== 1000 || typeof handler !== 'function') {
      return realSetInterval(handler, timeout, ...args);
    }
    const handle = ++nextHandle;
    clockTicks.set(handle, () => (handler as (...a: unknown[]) => void)(...args));
    return handle as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval);
  vi.spyOn(globalThis, 'clearInterval').mockImplementation(((
    handle?: ReturnType<typeof setInterval>,
  ) => {
    if (clockTicks.delete(handle)) return;
    realClearInterval(handle);
  }) as typeof clearInterval);
});

afterEach(() => {
  cleanup();
  clockTicks.clear();
  vi.restoreAllMocks();
});

function tickClock() {
  act(() => {
    for (const tick of [...clockTicks.values()]) tick();
  });
}

function Probe({ draft, tickOnCommit }: { draft: string; tickOnCommit: boolean }) {
  const shown = useServerAnchoredValue(GENERATED_AT, () => draft, draft);
  // يعمل بعد التزام الرسم وقبل التأثيرات المتأخرة، فيحاكي نبضة تصل في تلك الفجوة.
  useLayoutEffect(() => {
    if (tickOnCommit) for (const tick of [...clockTicks.values()]) tick();
  });
  return <output>{shown}</output>;
}

it('keeps the new draft projection when a tick lands between commit and the passive effects', () => {
  const { rerender } = render(<Probe draft="draft-a" tickOnCommit={false} />);
  expect(screen.getByRole('status').textContent).toBe('draft-a');

  rerender(<Probe draft="draft-b" tickOnCommit />);
  expect(screen.getByRole('status').textContent).toBe('draft-b');

  tickClock();
  expect(screen.getByRole('status').textContent).toBe('draft-b');
});
