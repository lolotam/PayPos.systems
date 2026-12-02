// قبول الحارس (ADR-0055 قرار 6): قراءة الخانات والتاريخ على لقطة واحدة، تقدير السقف،
// الحجز، وبعده التحقق من جيل الحجز كله — أي حركة على أي خانة بعد اللقطة بتقفل القبول
// وتتراجع عن الحجز (fail closed، #1408).

import { countMacosMinutes } from './macos-guard-accounting.mjs';
import {
  claimSlot,
  readSlots,
  releaseCreatedSlot,
  verifySnapshotGeneration,
} from './macos-guard-slots.mjs';

const MINUTE_MS = 60_000;

function refusal(config, reason, count = null, owner = config.owner) {
  return { admitted: false, slot: null, owner, count, reason };
}

async function readAdmissionInputs(io, config, now) {
  // بنقرا الخانات قبل سجل التشغيل عشان شغلانة خلصت وحرّرت خانتها ما تقعش بين القراءتين (#540).
  // ولأن جيل كل خانة بيتسجل معاها، أي حركة على المرجع بعد اللقطا بتتقفل وقت الحجز (#1408).
  const slots = await readSlots(io, config);
  const jobs = await io.listMacosJobs({ now, timeoutMinutes: config.timeoutMinutes });
  return { slots, jobs };
}

/**
 * عدّ الدقائق المستخدمة وفحص السقف، مرة واحدة على لقطة واحدة.
 * الدفعة كلها (staging + production) بتتقاس بنفس الدقائق المستخدمة: حجز الدفعة الأولى
 * مش بيعدّ من الدفعة التانية، وإلا اتحسب مرتين وقفل البناء وهو داخل السقف (P2 على #1395).
 *
 * @param {object} config إعداد الحارس
 * @param {{ slots: object[], jobs: object[], now: number, owners: Set<string> }} context
 * @returns {{ refusal: object | null, count: number | null }}
 */
function evaluateAllowance(config, { slots, jobs, now, owners }) {
  let count;
  try {
    count = countMacosMinutes(jobs, {
      slots,
      timeoutMinutes: config.timeoutMinutes,
      now,
      owners,
    });
  } catch (error) {
    return {
      refusal: refusal(config, `the guard could not validate usage timestamps: ${error.message}`),
      count: null,
    };
  }
  const room = config.slots * config.timeoutMinutes;
  if (config.allowanceMinutes < room) {
    return {
      refusal: refusal(config, 'the allowance leaves no room for the K slots', count),
      count,
    };
  }
  if (count + room > config.allowanceMinutes) {
    const reason = `the monthly allowance is reached (${count} + ${room} > ${config.allowanceMinutes})`;
    return { refusal: refusal(config, reason, count), count };
  }
  return { refusal: null, count };
}

function buildAdmission(config, now, owner) {
  return {
    version: 1,
    owner,
    leaseEnd: new Date(now + config.leaseMinutes * MINUTE_MS).toISOString(),
  };
}

/** تحرير الحجوزات اللي أنشأتها المحاولة دي بالظبط؛ الحجز المعاد استخدامه ما بيتلمسش. */
async function rollbackClaims({ io, claims }) {
  for (const claim of claims) {
    if (claim.createdSha === null) continue;
    try {
      const rollback = await releaseCreatedSlot({ io, claim });
      if (rollback.failed) {
        process.stderr.write(
          `macos-guard rollback could not release the slot for ${claim.owner}: ${rollback.reason}\n`,
        );
      }
    } catch (error) {
      process.stderr.write(
        `macos-guard rollback threw while releasing the slot for ${claim.owner}: ${error.message}\n`,
      );
    }
  }
}

/**
 * بعد الحجز: التأكد إن جيل الحجز كله لسه زي لقطة الاستهلاك. لو لأ بنتراجع عن اللي أنشأناه
 * بالظبط ونرفض (fail closed)، لأن شغلانة ممكن تكون بدأت أو خلصت بعد القراءة.
 *
 * @returns {Promise<string | null>} سبب الرفض، أو null لو الجيل سليم
 */
async function checkGenerationAfterClaim({ io, config, snapshot, claims }) {
  const check = await verifySnapshotGeneration({ io, config, snapshot, claims });
  if (check.ok) return null;
  await rollbackClaims({ io, claims });
  return check.reason;
}

export async function admit({ io, config }) {
  if (config.runnerOs !== 'Linux') return refusal(config, 'the guard runs on ubuntu only');
  if (config.mode === 'public') {
    return { admitted: true, slot: null, owner: config.owner, count: null, reason: null };
  }
  const now = config.now();
  let inputs;
  try {
    inputs = await readAdmissionInputs(io, config, now);
  } catch (error) {
    return refusal(config, `the guard could not read the repository: ${error.message}`);
  }
  const usage = evaluateAllowance(config, {
    ...inputs,
    now,
    owners: new Set([config.owner]),
  });
  if (usage.refusal !== null) return usage.refusal;
  const claim = await claimSlot({
    io,
    config,
    slots: inputs.slots,
    admission: buildAdmission(config, now, config.owner),
    now,
    count: usage.count,
    owner: config.owner,
  });
  if (!claim.admitted) return claim;
  const reason = await checkGenerationAfterClaim({
    io,
    config,
    snapshot: inputs.slots,
    claims: [claim],
  });
  return reason === null ? claim : refusal(config, reason, usage.count);
}

/** تسجّل الخانة المحجوزة مؤقتاً في المصفوفة المحلية لتجنّب إعادة تخصيص نفس الخانة داخل acceptAll (#616). */
function recordSlotInWorking(workingSlots, { slot, owner, now, leaseMinutes }) {
  const idx = workingSlots.findIndex((s) => s.slot === slot);
  const taken = {
    slot,
    owner,
    leaseEnd: new Date(now + leaseMinutes * MINUTE_MS).toISOString(),
    sha: `admitted-${slot}`,
  };
  if (idx === -1) workingSlots.push(taken);
  else workingSlots[idx] = taken;
}

/** حجز الـ owners واحد ورا التاني على لقطة واحدة؛ أول رفض بيوقف ويرجّع اللي اتحجز لحد دلوقتي. */
async function claimEach({ io, config, owners, inputs, now, count }) {
  const workingSlots = [...inputs.slots];
  const admissions = [];
  for (const owner of owners) {
    const result = await claimSlot({
      io,
      config,
      slots: workingSlots,
      admission: buildAdmission(config, now, owner),
      now,
      count,
      owner,
    });
    admissions.push(result);
    if (!result.admitted) return { admissions, complete: false };
    recordSlotInWorking(workingSlots, {
      slot: result.slot,
      owner,
      now,
      leaseMinutes: config.leaseMinutes,
    });
  }
  return { admissions, complete: true };
}

function publicAdmissions(config, owners) {
  return {
    admitted: true,
    admissions: owners.map((owner) => ({
      admitted: true,
      slot: null,
      owner,
      count: null,
      reason: null,
    })),
  };
}

/** حجز كل الـ flavours دفعة واحدة: أي رفض يتراجع عن الخانات السابقة لمنع حجز جزئي معطّل (#616). */
export async function admitAll({ io, config }) {
  const owners = config.owners ?? [config.owner];
  if (config.runnerOs !== 'Linux') {
    return { admitted: false, admissions: [refusal(config, 'the guard runs on ubuntu only')] };
  }
  if (config.mode === 'public') return publicAdmissions(config, owners);
  const now = config.now();
  let inputs;
  try {
    inputs = await readAdmissionInputs(io, config, now);
  } catch (error) {
    return {
      admitted: false,
      admissions: [refusal(config, `the guard could not read the repository: ${error.message}`)],
    };
  }
  const usage = evaluateAllowance(config, { ...inputs, now, owners: new Set(owners) });
  if (usage.refusal !== null) {
    return { admitted: false, admissions: owners.map((owner) => ({ ...usage.refusal, owner })) };
  }
  const claimed = await claimEach({ io, config, owners, inputs, now, count: usage.count });
  if (!claimed.complete) {
    const prior = claimed.admissions.slice(0, -1).filter((item) => item.admitted);
    await rollbackClaims({ io, claims: prior });
    return { admitted: false, admissions: claimed.admissions };
  }
  const reason = await checkGenerationAfterClaim({
    io,
    config,
    snapshot: inputs.slots,
    claims: claimed.admissions,
  });
  if (reason === null) return { admitted: true, admissions: claimed.admissions };
  return { admitted: false, admissions: [refusal(config, reason, usage.count)] };
}
