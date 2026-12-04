import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  awaitNoLiveBackfill,
  deferred,
  drainBackfill,
  SETTLE_AFTER_STOP_MS,
  STOP_TIMEOUT_MS,
  trackBackfill,
  WAIT_TIMEOUT_MS,
} from './employee-numbers.waits.ts';
import { settledBackfill } from './employee-numbers.harness.ts';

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
});

/** المهلة الكاملة: انتظار أول + إيقاف + انتظار بعد الإيقاف. */
const FULL_DRAIN_MS = WAIT_TIMEOUT_MS + STOP_TIMEOUT_MS + SETTLE_AFTER_STOP_MS;

describe('drainBackfill after stop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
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
    await vi.advanceTimersByTimeAsync(FULL_DRAIN_MS);
    await assertion;

    expect(stop).toHaveBeenCalledTimes(1);
    pending.resolve(undefined);
  });

  it('مهلة stop نفسه محدودة: stop المعلّق ما بيعلّقش التنظيف', async () => {
    const pending = deferred<undefined>();
    const stop = vi.fn(() => new Promise<void>(() => undefined));

    const drained = drainBackfill(pending.promise, stop);
    const assertion = expect(drained).rejects.toThrow(
      'timed out: the backfill to settle after stop',
    );
    await vi.advanceTimersByTimeAsync(FULL_DRAIN_MS);
    await assertion;

    expect(stop).toHaveBeenCalledTimes(1);
    pending.resolve(undefined);
  });

  it('بيرفض عند الحدّ الكامل لما stop ما بيرجعش (#1445)', async () => {
    // stop معلّق، فالحدّ لازم يشمل المهلات التلاتة — مش المهلة الافتراضية بس.
    const pending = deferred<undefined>();
    const stop = vi.fn(() => new Promise<void>(() => undefined));

    let rejected = false;
    const drained = drainBackfill(pending.promise, stop).catch(() => {
      rejected = true;
    });

    await vi.advanceTimersByTimeAsync(FULL_DRAIN_MS - 1);
    expect(rejected).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await drained;
    expect(rejected).toBe(true);
    pending.resolve(undefined);
  });
});

describe('awaitNoLiveBackfill', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('بيرجع فوراً لما مفيش backfills متسجّلة', async () => {
    await awaitNoLiveBackfill();
  });

  it('بيرجع لما backfill متتبَّع يستقر جوّه SETTLE_AFTER_STOP_MS', async () => {
    const pending = deferred<undefined>();
    trackBackfill(pending.promise);

    let done = false;
    const waiting = awaitNoLiveBackfill().then(() => (done = true));

    await vi.advanceTimersByTimeAsync(SETTLE_AFTER_STOP_MS - 1);
    expect(done).toBe(false);

    pending.resolve(undefined);
    await waiting;
    expect(done).toBe(true);
  });

  it('بيرمي fixture unsafe بعد المهلة، وبعد ما الـ backfill يستقر متأخر الانتظار الجديد بينجح', async () => {
    const pending = deferred<undefined>();
    trackBackfill(pending.promise);

    const blocked = awaitNoLiveBackfill();
    const assertion = expect(blocked).rejects.toThrow(
      'fixture unsafe: an earlier backfill is still running',
    );
    await vi.advanceTimersByTimeAsync(SETTLE_AFTER_STOP_MS);
    await assertion;

    // الاستقرار المتأخر يشيل القفل، فإعادة الضبط اللي بعدها ما تتسدّش للأبد.
    pending.resolve(undefined);
    await pending.promise;
    await awaitNoLiveBackfill();
  });

  it('settledBackfill بيسجّل الـ backfill، فإعادة الضبط بترفض وهو لسه شغّال', async () => {
    const pending = deferred<never>();
    const settled = settledBackfill(() => pending.promise, undefined as never);

    const blocked = awaitNoLiveBackfill();
    const assertion = expect(blocked).rejects.toThrow('fixture unsafe');
    await vi.advanceTimersByTimeAsync(SETTLE_AFTER_STOP_MS);
    await assertion;

    pending.reject(new Error('backfill failed'));
    await expect(settled).resolves.toMatchObject({ ok: false });
    await awaitNoLiveBackfill();
  });
});
