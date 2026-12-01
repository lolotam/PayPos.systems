import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred, drainBackfill, WAIT_TIMEOUT_MS } from './employee-numbers.harness.ts';

describe('drainBackfill', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('?????? stop ??? ????? ????? ??? ??? ????? ????? ???? backfill ?????', async () => {
    vi.useFakeTimers();
    const pending = deferred<undefined>();
    const stop = vi.fn(async () => {
      pending.resolve();
    });

    const drained = drainBackfill(pending.promise, stop);
    await vi.advanceTimersByTimeAsync(WAIT_TIMEOUT_MS);
    await drained;

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('?? ?????? stop ????? ????? backfill ??? ??????', async () => {
    vi.useFakeTimers();
    const settled = Promise.resolve('ok');
    const stop = vi.fn(async () => undefined);

    const drained = drainBackfill(settled, stop);
    await vi.advanceTimersByTimeAsync(WAIT_TIMEOUT_MS);
    await drained;

    expect(stop).not.toHaveBeenCalled();
  });

  it('?? ???? ????? ???? stop? ??? ?? ??? settled ???????', async () => {
    vi.useFakeTimers();
    const pending = deferred<undefined>();
    const stop = vi.fn(async () => {
      throw new Error('terminate failed');
    });

    const drained = drainBackfill(pending.promise, stop);
    const assertion = expect(drained).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(WAIT_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(WAIT_TIMEOUT_MS);
    await assertion;

    expect(stop).toHaveBeenCalledTimes(1);
  });
});
