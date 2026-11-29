#!/usr/bin/env node
// حارس الـ macOS (ADR-0055 قرار 6): هو اللي بيقول «ابدأ runner على macOS ولا لأ». القرار
// بيتاخد على Ubuntu قبل أي runner على macOS (قاعدة 1)، وكل نداء لـ GitHub بيعدي من io واحد
// متحقق فيه — عشان الاختبار يقود القواعد الست كلها من غير شبكة.

import { pathToFileURL } from 'node:url';

import { countMacosMinutes } from './macos-guard-accounting.mjs';
import {
  createGithubIo,
  DEFAULT_HISTORY_DEADLINE_MS,
  DEFAULT_MAX_REQUESTS,
  SLOT_REF_PREFIX,
} from './macos-guard-github.mjs';
import { claimSlot, readSlots, releaseSlot } from './macos-guard-slots.mjs';
import { parseTimestamp } from './macos-guard-time.mjs';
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

async function readAdmissionInputs(io, config, now) {
  // بنقرا الخانات قبل سجل التشغيل عشان شغلانة خلصت وحرّرت خانتها ما تقعش بين القراءتين (#540).
  const slots = await readSlots(io, config);
  const jobs = await io.listMacosJobs({ now });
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
      leaseMinutes: config.leaseMinutes,
      now,
      owners,
      run: config.run,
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
  const usage = evaluateAllowance(config, {
    ...inputs,
    now,
    owners: new Set([config.owner]),
  });
  if (usage.refusal !== null) return usage.refusal;
  return claimSlot({
    io,
    config,
    slots: inputs.slots,
    admission: buildAdmission(config, now, config.owner),
    now,
    count: usage.count,
    owner: config.owner,
  });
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
  const usage = evaluateAllowance(config, { ...inputs, now, owners: new Set(owners) });
  if (usage.refusal !== null) {
    return {
      admitted: false,
      admissions: owners.map((owner) => ({ ...usage.refusal, owner })),
    };
  }
  const workingSlots = [...inputs.slots];
  const admissions = [];
  for (const owner of owners) {
    const result = await claimSlot({
      io,
      config,
      slots: workingSlots,
      admission: buildAdmission(config, now, owner),
      now,
      count: usage.count,
      owner,
    });
    admissions.push(result);
    if (!result.admitted) {
      for (const prior of admissions.slice(0, -1)) {
        if (prior.slot === null) continue;
        try {
          const rollback = await releaseSlot({ io, config, owner: prior.owner });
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
  let leaseEnd;
  try {
    leaseEnd = parseTimestamp(match.leaseEnd, 'the admission leaseEnd');
  } catch {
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
  return releaseSlot({ io, config, owner });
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
    historyDeadlineMs: numberFromEnv(
      env.MACOS_GUARD_HISTORY_DEADLINE_MS,
      DEFAULT_HISTORY_DEADLINE_MS,
    ),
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
    historyDeadlineMs: config.historyDeadlineMs,
    now: config.now,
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
