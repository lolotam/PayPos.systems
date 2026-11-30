// دورة حياة خانة الحجز (ADR-0055 قرار 6، قاعدة 2): الخانة مرجع GitHub ثابت، إنشاء المرجع
// ذرّي (بيفشل لو الخانة موجودة)، والخانة المنتهية بترجع بالـ compare-and-swap نفسه.
//
// المقارنة الذرّية بتتحقق من جيل المرجع: الحجز بيتبني على الـ commit اللي شافته لقطة
// الاستهلاك، فلو المرجع اتحرك بعد اللقطا (حجز جديد، أو تحرير، أو استرداد) فالاستهلاك
// اللي اتقاس مش متأكد إنه لسه صح — فالحارس بيرفض (fail closed) بدل ما يحجز على أساس
// سقف قديم (#1408).

import { parseTimestamp } from './macos-guard-time.mjs';

const MINUTE_MS = 60_000;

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
 * @param {{ slots: number, timeoutMinutes: number, now: () => number }} config إعداد الحارس
 * @param {object[]} snapshot الخانات كما قرأتها لقطة الاستهلاك
 * @param {{ owner: string, slot: number, createdSha: string | null, reusedSha: string | null }[]} claims الحجوزات
 * @returns {Promise<{ ok: boolean, reason: string | null }>}
 */
export async function verifySnapshotGeneration({ io, config, snapshot, claims }) {
  let current;
  try {
    current = await readSlots(io, config);
  } catch (error) {
    return { ok: false, reason: `the slots could not be re-read: ${error.message}` };
  }
  const claimed = new Set(claims.map((claim) => claim.slot));
  for (let index = 1; index <= config.slots; index += 1) {
    if (claimed.has(index)) continue;
    const now = current.find((slot) => slot.slot === index);
    const before = snapshot.find((slot) => slot.slot === index);
    if (before?.sha !== now?.sha) {
      return {
        ok: false,
        reason: `the slot ${index} changed since the usage snapshot, so the monthly allowance cannot be trusted`,
      };
    }
  }
  const time = { timeoutMinutes: config.timeoutMinutes, now: config.now() };
  for (const claim of claims) {
    const problem = claimGenerationProblem(claim, current, time);
    if (problem !== null) return { ok: false, reason: problem };
  }
  return { ok: true, reason: null };
}

/**
 * هل الخانة لسه ماسكها المالك على الجيل بالظبط اللي الحجز سجّله؟ حجز اتعمل في المحاولة
 * دي لازم يبقى على الـ sha اللي أنشأناه، وحجز اتعاد استخدامه لازم يبقى على الـ sha اللي
 * شافته اللقطة. والاتنين لازم مهلتهم المتبقية تكفي مدة الشغلانة (نفس شرط `accept`، بالوقت
 * وقت التحقق مش وقت اللقطة): الحجز الجديد كمان، لأن قراءة التاريخ ممكن تاخد دقايق.
 *
 * @returns {string | null} سبب الرفض، أو null لو الخانة سليمة
 */
function claimGenerationProblem(claim, current, { timeoutMinutes, now }) {
  const held = current.find((slot) => slot.slot === claim.slot);
  if (held === undefined || held.released === true || held.owner !== claim.owner) {
    return `the slot of ${claim.owner} is not held after the admission`;
  }
  if (held.sha !== (claim.createdSha ?? claim.reusedSha)) {
    return `the slot ${claim.slot} of ${claim.owner} moved after it was claimed, so the admission cannot be trusted`;
  }
  let leaseEnd;
  try {
    leaseEnd = parseTimestamp(held.leaseEnd, `the slot ${claim.slot} leaseEnd`);
  } catch {
    return `the slot ${claim.slot} has an invalid lease timestamp`;
  }
  if (leaseEnd - now < timeoutMinutes * MINUTE_MS) {
    return `the slot ${claim.slot} has too little lease left for the job timeout (${timeoutMinutes} minutes)`;
  }
  return null;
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
  // نفس المالك ماسك خانة سليمة: بتتعاد استخدامها بدل ما ياخد خانة تانية (وإلا بيمسك اتنين)،
  // بس لو المهلة المتبقية تكفي الشغلانة؛ وإلا بنرفض بدل ما ناخد خانة تانية أو نمدّ الإيجار.
  const held = slots.find((slot) => isLiveHold(slot, owner, now));
  if (held !== undefined) return reuseHold({ config, held, now, count, owner });
  for (let index = 1; index <= config.slots; index += 1) {
    const existing = slots.find((slot) => slot.slot === index);
    const result = await claimIndex({ io, config, existing, index, admission, now, count, owner });
    if (result !== null) return result;
  }
  return refusal(config, 'every slot is taken', count, owner);
}

function reuseHold({ config, held, now, count, owner }) {
  const remaining = parseTimestamp(held.leaseEnd, 'the slot leaseEnd') - now;
  if (remaining < config.timeoutMinutes * MINUTE_MS) {
    return refusal(
      config,
      `the held slot ${held.slot} has too little lease left for the job timeout (${config.timeoutMinutes} minutes)`,
      count,
      owner,
    );
  }
  return admittedClaim({ slot: held.slot, owner, count, createdSha: null, reusedSha: held.sha });
}

/** نتيجة حجز ناجح وجيله: الـ sha اللي أنشأناه أو الـ sha اللي أعدنا استخدامه (واحد منهم بس). */
function admittedClaim({ slot, owner, count, createdSha, reusedSha }) {
  return { admitted: true, slot, owner, count, reason: null, createdSha, reusedSha };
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
  return admittedClaim({ slot: index, owner, count, createdSha: sha, reusedSha: null });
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
  if (error === null) {
    return admittedClaim({ slot: index, owner, count, createdSha: sha, reusedSha: null });
  }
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

/**
 * تحرير حجز أنشأناه نحن بالظبط (على الـ sha اللي كتبناه) لما الحجز بيتراجع. قبل ما نبني
 * commit التحرير بنقرا المرجع ونتأكد إنه لسه على الـ sha ده بالظبط؛ لو اتحرك أو اتبدّل
 * (حد تاني حجزه أو استرده) بنسيبه زي ما هو. بعدها التحديث fast-forward بس (`force: false`).
 * ومفيش لمس لحجز اتعاد استخدامه.
 *
 * حد معروف: الـ API ما بيدّيش compare-and-swap على قيمة المرجع الحالية، فالفحص والتحديث
 * مش ذرّيين. التحديث fast-forward بيرفض أي حركة لابن تاني، لكن مرجع اتعمله force-reset
 * (من الـ API أو بـ git push --force) لسلف الـ sha بتاعنا بين القراءة والتحديث ممكن يتكتب
 * عليه. ده مش معروض لأي حد غير اللي عنده حق كتابة على المستودع، والحارس ما بيدّعيش
 * مساواة ذرّية.
 *
 * @param {{ readSlot: Function, createCommit: Function, moveSlot: Function }} io واجهة GitHub
 * @param {{ slot: number, owner: string, createdSha: string | null }} claim الحجز
 * @returns {Promise<{ released: boolean, failed: boolean, reason: string | null }>}
 */
export async function releaseCreatedSlot({ io, claim }) {
  if (claim.createdSha === null) {
    return { released: false, failed: false, reason: 'the slot was reused, not created here' };
  }
  try {
    const current = await io.readSlot(claim.slot);
    if (current === null || current === undefined || current.sha !== claim.createdSha) {
      return { released: false, failed: false, reason: 'not mine any more' };
    }
    const sha = await io.createCommit({ version: 1, released: true }, claim.createdSha);
    await io.moveSlot(claim.slot, sha);
    return { released: true, failed: false, reason: null };
  } catch (error) {
    if (error.code === 'conflict') {
      return { released: false, failed: false, reason: 'not mine any more' };
    }
    return { released: false, failed: true, reason: error.message };
  }
}
