import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  assertNoLiveBackfill,
  deferred,
  drainBackfill,
  SETTLE_AFTER_STOP_MS,
  WAIT_TIMEOUT_MS,
} from './employee-numbers.waits.ts';

describe('drainBackfill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ما بيستدعيش stop لما الـ backfill يخلص جوّه المهلة', async () => {
    const stop = vi.fn(async () => undefined);

    await drainBackfill(Promise.resolve('ok'), stop);

    expect(stop).not.toHaveBeenCalled();
  });

  it('بيستنى الـ backfill بعد stop لحد ما يخلص في المهلة التانية', async () => {
    const pending = deferred<undefined>();
    const stop = vi.fn(async () => undefined);
    let done = false;
    const drained = drainBackfill(pending.promise, stop).then(() => (done = true));

    await vi.advanceTimersByTimeAsync(WAIT_TIMEOUT_MS - 1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SETTLE_AFTER_STOP_MS - 1);
    expect(done).toBe(false);

    pending.resolve(undefined);
    await drained;
    expect(done).toBe(true);
  });

  it('بيرمي لو الـ backfill لسه شغّال بعد stop، حتى لو stop رمى من غير وعد', async () => {
    const pending = deferred<undefined>();
    const stop = vi.fn((): Promise<void> => {
      throw new Error('terminate failed');
    });

    const drained = drainBackfill(pending.promise, stop);
    const assertion = expect(drained).rejects.toThrow(
      'timed out: the backfill to settle after stop',
    );
    await vi.advanceTimersByTimeAsync(2 * WAIT_TIMEOUT_MS);
    await assertion;

    expect(stop).toHaveBeenCalledTimes(1);
    expect(() => assertNoLiveBackfill()).toThrow('fixture unsafe');
  });

  it('مهلة stop نفسه محدودة: stop المعلّق ما بيعلّقش التنظيف', async () => {
    const pending = deferred<undefined>();
    const stop = vi.fn(() => new Promise<void>(() => undefined));

    const drained = drainBackfill(pending.promise, stop);
    const assertion = expect(drained).rejects.toThrow(
      'timed out: the backfill to settle after stop',
    );
    await vi.advanceTimersByTimeAsync(3 * WAIT_TIMEOUT_MS);
    await assertion;

    expect(stop).toHaveBeenCalledTimes(1);
  });
});
