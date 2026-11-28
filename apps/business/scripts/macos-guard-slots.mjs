// دورة حياة خانة الحجز (ADR-0055 قرار 6، قاعدة 2): الخانة مرجع GitHub ثابت، إنشاء المرجع
// ذرّي (بيفشل لو الخانة موجودة)، والخانة المنتهية بترجع بالـ compare-and-swap نفسه.

import { parseTimestamp } from './macos-guard-github.mjs';

function refusal(config, reason, count = null, owner = config.owner) {
  return { admitted: false, slot: null, owner, count, reason };
}

/**
 * قراءة خانات الحجز: الخانة المحرَّرة (tombstone) مش خانة محجوزة، فبترجع null.
 *
 * @param {{ readSlot: (index: number) => Promise<object | null> }} io واجهة GitHub
 * @param {{ slots: number }} config إعداد الحارس
 * @returns {Promise<object[]>} الخانات المحجوزة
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
 * الحجز الذرّي: أول خانة فاضية بتتاخد، أو خانة مسترجعة compare-and-swap.
 *
 * @param {{ createCommit: Function, createSlot: Function, moveSlot: Function }} io واجهة GitHub
 * @param {{ slots: number, owner: string }} config إعداد الحارس
 * @param {object[]} slots الخانات المحجوزة وقت القراءة
 * @param {object} admission حمولة الحجز
 * @param {number} now الوقت الحالي
 * @param {number | null} count الدقائق المستخدمة
 * @param {string} owner مفتاح المالك
 * @returns {Promise<object>} نتيجة الحجز
 */
export async function claimSlot({ io, config, slots, admission, now, count, owner }) {
  for (let index = 1; index <= config.slots; index += 1) {
    const existing = slots.find((slot) => slot.slot === index);
    const result = await claimIndex({ io, config, existing, index, admission, now, count, owner });
    if (result !== null) return result;
  }
  return refusal(config, 'every slot is taken', count, owner);
}

async function claimIndex({ io, config, existing, index, admission, now, count, owner }) {
  if (existing === undefined) return claimFreeSlot(io, config, index, admission, count, owner);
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
  try {
    const sha = await io.createCommit(admission, existing.sha);
    await io.moveSlot(index, sha);
    return { admitted: true, slot: index, owner, count, reason: null };
  } catch (error) {
    if (error.code === 'conflict') return null;
    return refusal(
      config,
      `the expired slot could not be reclaimed: ${error.message}`,
      count,
      owner,
    );
  }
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
  if (error.released !== true || error.currentSha === undefined) return null;
  try {
    const child = await io.createCommit(admission, error.currentSha);
    await io.moveSlot(index, child);
    return { admitted: true, slot: index, owner, count, reason: null };
  } catch (moveError) {
    if (moveError.code === 'conflict') return null;
    return refusal(
      config,
      `the released slot could not be taken: ${moveError.message}`,
      count,
      owner,
    );
  }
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
