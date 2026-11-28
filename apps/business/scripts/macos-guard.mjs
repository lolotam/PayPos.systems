#!/usr/bin/env node
// حارس الـ macOS (ADR-0055 قرار 6): هو اللي بيقول «ابدأ runner على macOS ولا لأ». القرار
// بيتاخد على Ubuntu قبل أي runner على macOS (قاعدة 1)، وكل نداء لـ GitHub بيعدي من io واحد
// متحقق فيه — عشان الاختبار يقود القواعد الست كلها من غير شبكة.

import { pathToFileURL } from 'node:url';

import {
  createGithubIo,
  cycleStartMs,
  DEFAULT_MAX_REQUESTS,
  parseTimestamp,
  SLOT_REF_PREFIX,
} from './macos-guard-github.mjs';
import { findUnguardedMacosWorkflowLines, scanWorkflowDirectory } from './macos-guard-workflow.mjs';

export { findUnguardedMacosWorkflowLines, scanWorkflowDirectory, SLOT_REF_PREFIX };

export const DEFAULT_SLOTS = 2;
export const DEFAULT_TIMEOUT_MINUTES = 45;
export const DEFAULT_LEASE_MINUTES = 120;
export const DEFAULT_ALLOWANCE_MINUTES = 180;

const MINUTE_MS = 60_000;

/**
 * مفتاح المالك بتاع الحجز: من غيره حد تاني يقدر ياخد خانة العامل ده.
 * @param {{ runId: string, runAttempt: string, jobKey: string, flavour: string }} parts
 * @returns {string}
 */
export function ownerKey({ runId, runAttempt, jobKey, flavour }) {
  return `${runId}/${runAttempt}/${jobKey}/${flavour}`;
}

/** الحارس نفسه: التزام بالقواعد كلها من admission مفرد أو لجميع الـ flavours في قراءة واحدة. */
export function createGuard({ io, config }) {
  return {
    admit: () => admit({ io, config }),
    admitAll: () => admitAll({ io, config }),
    accept: () => accept({ io, config }),
    release: (overrideOwner) => release({ io, config, owner: overrideOwner ?? config.owner }),
  };
}

function refusal(config, reason, count = null, owner = config.owner) {
  return { admitted: false, slot: null, owner, count, reason };
}

async function readSlots(io, config) {
  const slots = [];
  for (let index = 1; index <= config.slots; index += 1) {
    const slot = await io.readSlot(index);
    if (slot !== null && slot !== undefined) slots.push(slot);
  }
  return slots;
}

function isMacosJob(job) {
  return job.labels.some((label) => label === 'macos' || label.startsWith('macos-'));
}

function finishedJobMinutes(job, cycleStart) {
  if (job.startedAt === null || job.completedAt === null) return 0;
  if (!Number.isFinite(job.startedAt) || !Number.isFinite(job.completedAt)) {
    throw new Error('the job has a non-finite timestamp');
  }
  const duration = job.completedAt - job.startedAt;
  if (!Number.isFinite(duration) || duration < 0) throw new Error('the job duration is invalid');
  if (job.startedAt < cycleStart) return 0;
  return Math.ceil(duration / MINUTE_MS);
}

/** عدّ دقائق الـ macOS مع التحقق من سلامة كل الأوقات وإسقاط المهام المنتهية الصلاحية (#540، #617). */
function countMacosMinutes(
  jobs,
  { slots, timeoutMinutes, leaseMinutes = DEFAULT_LEASE_MINUTES, now, owner, run },
) {
  const cycleStart = cycleStartMs(now);
  const heldRuns = new Set();
  let total = 0;
  for (const slot of slots) {
    const leaseEnd = parseTimestamp(slot.leaseEnd, 'slot leaseEnd');
    if (leaseEnd <= now) continue;
    heldRuns.add(String(slot.owner).split('/').slice(0, 2).join('/'));
    if (slot.owner === owner) continue;
    total += timeoutMinutes;
  }
  for (const job of jobs) {
    if (!isMacosJob(job)) continue;
    const finished = job.conclusion !== null && job.conclusion !== undefined;
    if (finished) {
      total += finishedJobMinutes(job, cycleStart);
      continue;
    }
    const jobRun = `${job.runId}/${job.runAttempt}`;
    if (jobRun === run || heldRuns.has(jobRun)) continue;
    const refTime = job.startedAt ?? job.createdAt ?? null;
    if (refTime !== null) {
      if (!Number.isFinite(refTime)) throw new Error('the running job has a non-finite timestamp');
      // أي شغلانة اتلغت قبل البدء أو فضلت من غير ما تخلص بعد الإيجار بتقع تلقائيًا (#540).
      if (now - refTime >= leaseMinutes * MINUTE_MS) continue;
    }
    total += timeoutMinutes;
  }
  return total;
}

async function admitWithState({ io, config, slots, jobs, now, owner }) {
  let count;
  try {
    count = countMacosMinutes(jobs, {
      slots,
      timeoutMinutes: config.timeoutMinutes,
      leaseMinutes: config.leaseMinutes,
      now,
      owner,
      run: config.run,
    });
  } catch (error) {
    return refusal(
      config,
      `the guard could not validate usage timestamps: ${error.message}`,
      null,
      owner,
    );
  }
  const room = config.slots * config.timeoutMinutes;
  if (config.allowanceMinutes < room) {
    return refusal(config, 'the allowance leaves no room for the K slots', count, owner);
  }
  if (count + room > config.allowanceMinutes) {
    const reason = `the monthly allowance is reached (${count} + ${room} > ${config.allowanceMinutes})`;
    return refusal(config, reason, count, owner);
  }
  const admission = {
    version: 1,
    owner,
    leaseEnd: new Date(now + config.leaseMinutes * MINUTE_MS).toISOString(),
  };
  return claimSlot({ io, config, slots, admission, now, count, owner });
}

async function readAdmissionInputs(io, config, now) {
  // بنقرا الخانات قبل سجل التشغيل عشان شغلانة خلصت وحرّرت خانتها ما تقعش بين القراءتين (#540).
  const slots = await readSlots(io, config);
  const jobs = await io.listMacosJobs({ now });
  return { slots, jobs };
}

async function admit({ io, config }) {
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
  return admitWithState({ io, config, ...inputs, now, owner: config.owner });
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

/** حجز كل الـ flavours دفعة واحدة: أي رفض يتراجع عن الخانات السابقة لمنع حجز جزئي معطّل (#616). */
async function admitAll({ io, config }) {
  const owners = config.owners ?? [config.owner];
  if (config.runnerOs !== 'Linux') {
    return { admitted: false, admissions: [refusal(config, 'the guard runs on ubuntu only')] };
  }
  if (config.mode === 'public') {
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
  const workingSlots = [...inputs.slots];
  const admissions = [];
  for (const owner of owners) {
    const result = await admitWithState({
      io,
      config,
      slots: workingSlots,
      jobs: inputs.jobs,
      now,
      owner,
    });
    admissions.push(result);
    if (!result.admitted) {
      for (const prior of admissions.slice(0, -1)) {
        if (prior.slot === null) continue;
        try {
          const rollback = await release({ io, config, owner: prior.owner });
          if (rollback.failed) {
            process.stderr.write(
              `macos-guard rollback could not release slot ${prior.slot} for ${prior.owner}: ${rollback.reason}\n`,
            );
          }
        } catch (error) {
          process.stderr.write(
            `macos-guard rollback threw while releasing slot ${prior.slot} for ${prior.owner}: ${error.message}\n`,
          );
        }
      }
      return { admitted: false, admissions };
    }
    recordSlotInWorking(workingSlots, {
      slot: result.slot,
      owner,
      now,
      leaseMinutes: config.leaseMinutes,
    });
  }
  return { admitted: true, admissions };
}

async function claimSlot({ io, config, slots, admission, now, count, owner }) {
  for (let index = 1; index <= config.slots; index += 1) {
    const existing = slots.find((slot) => slot.slot === index);
    const result = await claimIndex({ io, config, existing, index, admission, now, count, owner });
    if (result !== null) return result;
  }
  return refusal(config, 'every slot is taken', count, owner);
}

async function claimIndex({ io, config, existing, index, admission, now, count, owner }) {
  if (existing === undefined) return claimFreeSlot(io, config, index, admission, count, owner);
  const leaseEnd = Date.parse(existing.leaseEnd);
  if (!Number.isFinite(leaseEnd)) {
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

/** التحقق عند تشغيل macOS من أن المهلة المتبقية في العقد تكفي مدة العمل المحددة (#616). */
async function accept({ io, config }) {
  if (config.mode === 'public') {
    return { accepted: true, slot: null, owner: config.owner, reason: null };
  }
  let slots;
  try {
    slots = await readSlots(io, config);
  } catch (error) {
    return { accepted: false, slot: null, owner: config.owner, reason: error.message };
  }
  const now = config.now();
  const match = slots.find((slot) => slot.owner === config.owner);
  if (match === undefined) {
    return {
      accepted: false,
      slot: null,
      owner: config.owner,
      reason: 'no admission for this job',
    };
  }
  const leaseEnd = Date.parse(match.leaseEnd);
  if (!Number.isFinite(leaseEnd)) {
    return {
      accepted: false,
      slot: null,
      owner: config.owner,
      reason: 'the admission lease is invalid',
    };
  }
  const remaining = leaseEnd - now;
  if (!Number.isFinite(remaining) || remaining < config.timeoutMinutes * MINUTE_MS) {
    const minutes = Math.max(0, Math.floor(remaining / MINUTE_MS));
    return {
      accepted: false,
      slot: null,
      owner: config.owner,
      reason: `the lease has ${minutes} minutes left, less than the job timeout (${config.timeoutMinutes})`,
    };
  }
  return { accepted: true, slot: match.slot, owner: match.owner, reason: null };
}

/** تحرير الخانة المملوكة لهذا المالك عبر كتابة علامة تحرير ذرّية (CAS) على المرجع (#621). */
async function release({ io, config, owner }) {
  if (config.mode === 'public') {
    return { released: false, slot: null, failed: false, reason: 'public mode holds no slot' };
  }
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

function numberFromEnv(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** استخلاص إعدادات الحارس من متغيرات البيئة مع إغلاق فوري لأي قائمة flavours فاسدة (#615). */
export function configFromEnv(env) {
  const runId = env.GITHUB_RUN_ID ?? '';
  const runAttempt = env.GITHUB_RUN_ATTEMPT ?? '1';
  const jobKey = env.MACOS_GUARD_JOB_KEY ?? '';
  const rawFlavours = env.MACOS_GUARD_FLAVOURS ?? env.MACOS_GUARD_FLAVOUR ?? '';
  const flavours =
    rawFlavours === ''
      ? ['']
      : rawFlavours.split(',').map((item) => {
          const trimmed = item.trim();
          if (trimmed === '') {
            throw new Error('MACOS_GUARD_FLAVOURS contains an empty flavour entry');
          }
          return trimmed;
        });
  const firstFlavour = flavours[0] ?? '';
  return {
    mode: env.MACOS_GUARD_MODE === 'public' ? 'public' : 'enforce',
    runnerOs: env.RUNNER_OS ?? '',
    owner: ownerKey({ runId, runAttempt, jobKey, flavour: firstFlavour }),
    owners: flavours.map((flavour) => ownerKey({ runId, runAttempt, jobKey, flavour })),
    run: `${runId}/${runAttempt}`,
    slots: numberFromEnv(env.MACOS_GUARD_SLOTS, DEFAULT_SLOTS),
    timeoutMinutes: numberFromEnv(env.MACOS_GUARD_JOB_TIMEOUT_MINUTES, DEFAULT_TIMEOUT_MINUTES),
    leaseMinutes: numberFromEnv(env.MACOS_GUARD_LEASE_MINUTES, DEFAULT_LEASE_MINUTES),
    allowanceMinutes: numberFromEnv(env.MACOS_GUARD_ALLOWANCE_MINUTES, DEFAULT_ALLOWANCE_MINUTES),
    maxRequests: numberFromEnv(env.MACOS_GUARD_MAX_REQUESTS, DEFAULT_MAX_REQUESTS),
    now: () => Date.now(),
  };
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function runWorkflowScan(dir = '.github/workflows') {
  const findings = scanWorkflowDirectory(dir);
  for (const item of findings) process.stderr.write(`::error::${item.reason}\n`);
  if (findings.length > 0) process.exit(1);
}

async function main(command, arg) {
  if (command === 'scan-workflows') return runWorkflowScan(arg);
  const config = configFromEnv(process.env);
  const io = createGithubIo({
    token: process.env.GITHUB_TOKEN,
    repository: process.env.GITHUB_REPOSITORY,
    headSha: process.env.GITHUB_SHA,
    maxRequests: config.maxRequests,
  });
  const guard = createGuard({ io, config });
  if (command === 'admit') {
    const result = await guard.admitAll();
    const reqs = io.getRequestCount();
    if (!result.admitted) {
      const denied = result.admissions[result.admissions.length - 1];
      fail(`macos-guard refused the admission (${reqs} requests): ${denied?.reason ?? 'unknown'}`);
    }
    for (const item of result.admissions) {
      process.stdout.write(
        `macos-guard admitted the slot ${item.slot ?? 'none'} for ${item.owner} (${reqs} requests)\n`,
      );
    }
    return;
  }
  if (command === 'accept') {
    const result = await guard.accept();
    if (!result.accepted) fail(`macos-guard refused the admission: ${result.reason}`);
    return;
  }
  if (command === 'release') {
    const result = await guard.release();
    if (result.failed) fail(`macos-guard did not release a slot: ${result.reason}`);
    return;
  }
  process.stderr.write('Usage: node macos-guard.mjs <admit|accept|release|scan-workflows>\n');
  process.exit(2);
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main(process.argv[2], process.argv[3]);
