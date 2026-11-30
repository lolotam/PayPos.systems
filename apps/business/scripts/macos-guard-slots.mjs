// دورة حياة خانة الحجز (ADR-0055 قرار 6، قاعدة 2): الخانة مرجع GitHub ثابت، إنشاء المرجع
// ذرّي (بيفشل لو الخانة موجودة)، والخانة المنتهية بترجع بالـ compare-and-swap نفسه.
//
// المقارنة الذرّية بتتحقق من جيل المرجع: الحجز بيتبني على الـ commit اللي شافته لقطة
// الاستهلاك، فلو المرجع اتحرك بعد اللقطا (حجز جديد، أو تحرير، أو استرداد) فالاستهلاك
// اللي اتقاس مش متأكد إنه لسه صح — فالحارس بيرفض (fail closed) بدل ما يحجز على أساس
// سقف قديم (#1408).

import { parseTimestamp } from './macos-guard-time.mjs';

function refusal(config, reason, count = null, owner = config.owner) {
  return { admitted: false, slot: null, owner, count, reason };
}

/**
 * قراءة خانات الحجز: كل خانة بترجع جيلها (الـ sha) كمان، والخانة المحرَّرة
 * (tombstone) بترجع مش بحالة محجوزة — بس بجيلها، عشان الحجز يقارن بالجيل ده.
 *
 * @param {{ readSlot: (index: number) => Promise<object | null> }} io واجهة GitHub
 * @param {{ slots: number }} config إعداد الحارس
 * @returns {Promise<object[]>} الخانات المقروءة
 */
export async function readSlots(io, config) {
  const slots = [];
  for (let index = 1; index <= config.slots; index += 1) {
    const slot = await io.readSlot(index);
    if (slot !== null && slot !== undefined) slots.push(slot);
  }
  return slots;
}

/**
 * التحقق من جيل الحجز كله بعد الحجز: كل خانة مش بتاعتنا لازم تكون لسه على نفس الـ sha
 * اللي شافته لقطة الاستهلاك (بما فيها الخانات اللي الحجز ما لمسهاش، والخانة اللي اتعاد
 * استخدامها لنفس المالك)، وكل مالك حجزناله لازم لسه ماسك خانة. أي تغيير (حجز جديد،
 * تحرير، استرداد) معناه إن الاستهلاك اللي اتقاس ممكن يكون ناقص (شغلانة بدأت أو خلصت
 * بعد القراءة)، فالنتيجة رفض (fail closed) والحاجز بيتراجع عن حجزه.
 *
 * ده مش ذرّي على مستوى المستودع كله: GitHub ما بيدّيش compare-and-swap على أكتر من مرجع.
 * الاثنين اللي بيحجزوا مع بعض كل واحد بيشوف حجز التاني في فحصه بعد الحجز، فمفيش حد
 * بيعدّي من غير ما يشوف الآخر (النتيجة الأسوأ رفضهم الاثنين، مش قبولهم الاثنين).
 *
 * @param {{ readSlot: Function }} io واجهة GitHub
 * @param {{ slots: number }} config إعداد الحارس
 * @param {object[]} snapshot الخانات كما قرأتها لقطة الاستهلاك
 * @param {Set<string>} owners مفاتيح المالكين اللي حجزنالهم
 * @returns {Promise<{ ok: boolean, reason: string | null }>}
 */
export async function verifySnapshotGeneration({ io, config, snapshot, owners }) {
  let current;
  try {
    current = await readSlots(io, config);
  } catch (error) {
    return { ok: false, reason: `the slots could not be re-read: ${error.message}` };
  }
  for (let index = 1; index <= config.slots; index += 1) {
    const now = current.find((slot) => slot.slot === index);
    const ours = now !== undefined && now.released !== true && owners.has(now.owner);
    if (ours) continue;
    const before = snapshot.find((slot) => slot.slot === index);
    if (before?.sha !== now?.sha) {
      return {
        ok: false,
        reason: `the slot ${index} changed since the usage snapshot, so the monthly allowance cannot be trusted`,
      };
    }
  }
  for (const owner of owners) {
    if (!current.some((slot) => slot.released !== true && slot.owner === owner)) {
      return { ok: false, reason: `the slot of ${owner} is not held after the admission` };
    }
  }
  return { ok: true, reason: null };
}

/**
 * الحجز الذرّي: أول خانة فاضية بتتاخد، أو خانة مسترجعة compare-and-swap.
 *
 * @param {{ createCommit: Function, createSlot: Function, moveSlot: Function }} io واجهة GitHub
 * @param {{ slots: number, owner: string }} config إعداد الحارس
 * @param {object[]} slots الخانات المقروءة وقت القراءة
 * @param {object} admission حمولة الحجز
 * @param {number} now الوقت الحالي
 * @param {number | null} count الدقائق المستخدمة
 * @param {string} owner مفتاح المالك
 * @returns {Promise<object>} نتيجة الحجز
 */
export async function claimSlot({ io, config, slots, admission, now, count, owner }) {
  // نفس المالك ماسك خانة سليمة: بتتعاد استخدامها بدل ما ياخد خانة تانية (وإلا بيمسك اتنين).
  const held = slots.find((slot) => isLiveHold(slot, owner, now));
  if (held !== undefined) return { admitted: true, slot: held.slot, owner, count, reason: null };
  for (let index = 1; index <= config.slots; index += 1) {
    const existing = slots.find((slot) => slot.slot === index);
    const result = await claimIndex({ io, config, existing, index, admission, now, count, owner });
    if (result !== null) return result;
  }
  return refusal(config, 'every slot is taken', count, owner);
}

function isLiveHold(slot, owner, now) {
  if (slot.released === true || slot.owner !== owner) return false;
  try {
    return parseTimestamp(slot.leaseEnd, 'the slot leaseEnd') > now;
  } catch {
    return false;
  }
}

async function claimIndex({ io, config, existing, index, admission, now, count, owner }) {
  if (existing === undefined) return claimFreeSlot(io, config, index, admission, count, owner);
  // خانة محرَّرة: جيلها هو أساس المقارنة الذرّية بتاع الاسترداد.
  if (existing.released === true) {
    return reclaimSlot(io, config, existing.sha, index, admission, count, owner);
  }
  let leaseEnd;
  try {
    leaseEnd = parseTimestamp(existing.leaseEnd, `the slot ${index} leaseEnd`);
  } catch {
    return refusal(config, `the slot ${index} has an invalid lease timestamp`, count, owner);
  }
  if (existing.owner === owner && leaseEnd > now) {
    return { admitted: true, slot: index, owner, count, reason: null };
  }
  if (leaseEnd > now) return null;
  return reclaimSlot(io, config, existing.sha, index, admission, count, owner);
}

/**
 * استرداد خانة بـ compare-and-swap من جيل معروف: لو المرجع اتحرك بعد لقطة الاستهلاك
 * فالاستخدام اللي اتقاس مش أكيد، فالحارس بيرفض بدل ما يسترد على أساس سقف قديم.
 */
async function reclaimSlot(io, config, parentSha, index, admission, count, owner) {
  let sha;
  try {
    sha = await io.createCommit(admission, parentSha);
  } catch (error) {
    return refusal(
      config,
      `the expired slot could not be reclaimed: ${error.message}`,
      count,
      owner,
    );
  }
  try {
    await io.moveSlot(index, sha);
  } catch (error) {
    if (error.code === 'conflict') {
      return refusal(
        config,
        `the slot ${index} changed since the usage snapshot, so the monthly allowance cannot be trusted`,
        count,
        owner,
      );
    }
    return refusal(
      config,
      `the expired slot could not be reclaimed: ${error.message}`,
      count,
      owner,
    );
  }
  return { admitted: true, slot: index, owner, count, reason: null };
}

async function attemptCreateSlot(io, index, sha) {
  try {
    await io.createSlot(index, sha);
    return null;
  } catch (error) {
    // لو الـ ref اختفى بين 422 وإعادة القراءة بنلاقي currentSha مش متعرف: بنعيد المحاولة مرة (#621).
    if (error.code === 'conflict' && error.currentSha === undefined) {
      try {
        await io.createSlot(index, sha);
        return null;
      } catch (retryError) {
        return retryError;
      }
    }
    return error;
  }
}

async function claimFreeSlot(io, config, index, admission, count, owner) {
  let sha;
  try {
    sha = await io.createCommit(admission, null);
  } catch (error) {
    return refusal(config, `the slot could not be reserved: ${error.message}`, count, owner);
  }
  const error = await attemptCreateSlot(io, index, sha);
  if (error === null) return { admitted: true, slot: index, owner, count, reason: null };
  if (error.code !== 'conflict') {
    return refusal(config, `the slot could not be reserved: ${error.message}`, count, owner);
  }
  if (error.currentSha === undefined) {
    return refusal(
      config,
      `the slot ${index} could not be reserved: ${error.message}`,
      count,
      owner,
    );
  }
  // المرجع ظهر بعد لقطة الاستهلاك: يعني حجز جديد أو شغلانة ما اتقاستش، فالاستهلاك
  // اللي اتقاس مش أكيد — فالحارس بيرفض (fail closed).
  return refusal(
    config,
    `the slot ${index} was reserved after the usage snapshot, so the monthly allowance cannot be trusted`,
    count,
    owner,
  );
}

/**
 * تحرير الخانة المملوكة لهذا المالك عبر كتابة علامة تحرير ذرّية (CAS) على المرجع (#621).
 *
 * @param {{ readSlot: Function, createCommit: Function, moveSlot: Function }} io واجهة GitHub
 * @param {{ owner: string }} config إعداد الحارس
 * @param {string} owner مفتاح المالك
 * @returns {Promise<{ released: boolean, slot: number | null, failed: boolean, reason: string | null }>}
 */
export async function releaseSlot({ io, config, owner }) {
  let slots;
  try {
    slots = await readSlots(io, config);
  } catch (error) {
    return { released: false, slot: null, failed: true, reason: error.message };
  }
  const mine = slots.find((slot) => slot.owner === owner);
  if (mine === undefined) {
    return { released: false, slot: null, failed: false, reason: 'this job holds no slot' };
  }
  try {
    const sha = await io.createCommit({ version: 1, released: true }, mine.sha);
    await io.moveSlot(mine.slot, sha);
    return { released: true, slot: mine.slot, failed: false, reason: null };
  } catch (error) {
    if (error.code === 'conflict') {
      return { released: false, slot: mine.slot, failed: false, reason: 'not mine any more' };
    }
    return { released: false, slot: mine.slot, failed: true, reason: error.message };
  }
}
