import type { JobStatus, SyncOptions } from "../../extension/src/protocol";
import { knownCompanies, mergeSync, needsCompanies, needsHistory, type SyncPayload } from "../core/dataset";
import { profileKey } from "../core/text";
import type { RawConnection, SyncState } from "../core/types";
import { cancelSync, clearExtensionData, collectResult, detectExtension, startSync, supportsCompanies, supportsHistory, syncStatus } from "../linkedin/bridge";
import { afterPress } from "./afterPress";
import { badge, type Ctx } from "./context";
import { fmtNumber, h, whenIdle } from "./dom";
import { arabicError, errorText } from "./errors";

export type ExtensionState = "unknown" | "ready" | "missing";

export const linkedinSync = {
  state: "unknown" as ExtensionState,
  version: "",
  history: false,
  companies: false,
  job: null as JobStatus | null,
  autoPaused: "",
  autoError: "",
};

export type ManualSyncOptions = Omit<SyncOptions, "quick">;

const JOB_LINE_ID = "sync-job";
const MAX_STATUS_FAILURES = 3;
const FINISH_LOCK = "lnt.sync.finish";
const LAST_START_KEY = "lnt.sync.lastStart";

const PHASE_AR: Record<string, string> = {
  starting: "تجهيز",
  profile: "قراءة بروفايلك",
  connections: "سحب الأشخاص",
  companies: "قراءة شركات الأشخاص",
  discovery: "تجهيز الرسائل",
  conversations: "سحب المحادثات",
  messages: "سحب الرسائل",
  finished: "انتهى",
};

let poller: ReturnType<typeof setInterval> | undefined;
let detecting: Promise<void> | null = null;
let finishing = false;
let starting = false;
let repaintPending = false;
let emitPending = false;
let memoryLastStart = 0;
const autoJobs = new Set<string>();

export function lastSyncStart(): number {
  try {
    const value = Number(localStorage.getItem(LAST_START_KEY));
    return Number.isFinite(value) && value > 0 ? value : memoryLastStart;
  } catch {
    return memoryLastStart;
  }
}

function markSyncStart(): void {
  memoryLastStart = Date.now();
  try {
    localStorage.setItem(LAST_START_KEY, String(memoryLastStart));
  } catch {
    return;
  }
}

function isAuto(job: JobStatus): boolean {
  return job.options.quick === true || autoJobs.has(job.id);
}

function emitWhenIdle(ctx: Ctx): void {
  if (emitPending) return;
  emitPending = true;
  whenIdle(() => afterPress(() => {
    emitPending = false;
    ctx.store.emit();
  }));
}

function repaintWhenIdle(rerender: () => void): void {
  if (repaintPending) return;
  repaintPending = true;
  whenIdle(() => afterPress(() => {
    repaintPending = false;
    rerender();
  }));
}

function knownPeople(connections: RawConnection[]): Set<string> {
  return new Set(connections.map((c) => profileKey(c.profileUrl)).filter(Boolean));
}

function missesData(since: JobStatus["since"], sync: SyncState): boolean {
  return since.newestConnectionAt > sync.newestConnectionAt || since.newestMessageAt > sync.newestMessageAt;
}

async function collectQuietly(ctx: Ctx, job: JobStatus): Promise<SyncPayload | undefined> {
  try {
    return await collectResult(job, () => undefined);
  } catch (error) {
    ctx.toast(errorText(error), "error");
    return undefined;
  }
}

async function oneTabAtATime(task: () => Promise<void>): Promise<void> {
  if (navigator.locks) await navigator.locks.request(FINISH_LOCK, task);
  else await task();
}

async function finishSync(ctx: Ctx, job: JobStatus): Promise<void> {
  if (finishing) return;
  finishing = true;
  try {
    await oneTabAtATime(async () => {
      const latest = await syncStatus();
      if (latest?.id === job.id && latest.state === "done" && !latest.collected) await takeResult(ctx, latest);
    });
  } finally {
    finishing = false;
  }
}

async function takeResult(ctx: Ctx, job: JobStatus): Promise<void> {
  const auto = isAuto(job);
  autoJobs.delete(job.id);
  const payload = auto ? await collectQuietly(ctx, job) : await ctx.busy("نقل البيانات من الإضافة…", (progress) => collectResult(job, progress));
  if (!payload) return;
  if (job.counts.connections + job.counts.messages > 0 && payload.connections.length + payload.messages.length === 0) return;
  if (missesData(job.since, ctx.store.state.dataset.sync)) {
    await clearExtensionData().catch(() => undefined);
    ctx.toast("بياناتك تغيّرت والمزامنة شغّالة، فما ضفت نتيجتها عشان ما يضيع إشي بالنص. اعمل مزامنة مرة ثانية.", "error");
    return;
  }
  let people = 0;
  let messages = 0;
  ctx.store.update((s) => {
    const known = knownPeople(s.dataset.connections);
    const before = s.dataset.messages.length;
    s.dataset = mergeSync(s.dataset, payload);
    if (linkedinSync.history && job.options.messages && !job.since.newestMessageAt) {
      s.dataset.sync.historyTriedAt = payload.collectedAt;
      if (job.history) s.dataset.sync.historyAt = payload.collectedAt;
    }
    if (job.since.companies?.all) {
      s.dataset.sync.companiesTriedAt = payload.collectedAt;
      if (job.companies) s.dataset.sync.companiesAt = payload.collectedAt;
    }
    people = payload.connections.filter((c) => !known.has(profileKey(`https://www.linkedin.com/in/${c.slug}`))).length;
    messages = s.dataset.messages.length - before;
  }, { emit: false });
  if (await ctx.store.flush()) await clearExtensionData().catch(() => undefined);
  if (auto) {
    if (people > 0 || messages > 0) {
      ctx.toast(`مزامنة تلقائية: ${fmtNumber(messages)} رسالة جديدة، ${fmtNumber(people)} شخص جديد`);
      emitWhenIdle(ctx);
    }
    return;
  }
  emitWhenIdle(ctx);
  ctx.toast(`تمت المزامنة: ${fmtNumber(people)} شخص جديد، ${fmtNumber(payload.connections.length - people)} تحدّثت بياناتهم، ${fmtNumber(messages)} رسالة جديدة`);
  for (const n of payload.notes) ctx.toast(arabicError(n));
}

function stopPolling(): void {
  clearInterval(poller);
  poller = undefined;
}

function showProgress(job: JobStatus): void {
  const line = document.getElementById(JOB_LINE_ID);
  const next = line ? syncJobLine(job) : null;
  if (next) line?.replaceWith(next);
}

async function settleJob(ctx: Ctx, job: JobStatus | null): Promise<void> {
  if (job?.state === "done" && !job.collected) await finishSync(ctx, job);
  if (job?.state !== "error") return;
  if (isAuto(job)) linkedinSync.autoPaused = arabicError(job.error);
  ctx.toast(arabicError(job.error), "error");
}

function poll(ctx: Ctx, rerender: () => void): void {
  stopPolling();
  let failures = 0;
  const own = setInterval(() => {
    syncStatus()
      .then((job) => {
        if (poller !== own) return;
        failures = 0;
        linkedinSync.job = job;
        if (job?.state === "running") {
          showProgress(job);
          return;
        }
        stopPolling();
        settleJob(ctx, job)
          .catch((error: unknown) => ctx.toast(errorText(error), "error"))
          .finally(() => repaintWhenIdle(rerender));
      })
      .catch((error: unknown) => {
        failures += 1;
        if (poller !== own || failures < MAX_STATUS_FAILURES) return;
        stopPolling();
        linkedinSync.job = null;
        ctx.toast(errorText(error), "error");
        redetectSync(ctx, rerender);
      });
  }, 2000);
  poller = own;
}

export function detectSync(ctx: Ctx, rerender: () => void): Promise<void> {
  detecting ??= detectExtension().then((hello) => {
    if (!hello) {
      linkedinSync.state = "missing";
      repaintWhenIdle(rerender);
      return;
    }
    linkedinSync.state = "ready";
    linkedinSync.version = hello.version;
    linkedinSync.history = supportsHistory(hello);
    linkedinSync.companies = supportsCompanies(hello);
    linkedinSync.job = hello.job;
    if (hello.job?.state === "running") poll(ctx, rerender);
    else if (hello.job?.state === "done" && !hello.job.collected && hello.job.finishedAt > ctx.store.state.dataset.sync.lastSyncAt) void finishSync(ctx, hello.job).then(() => repaintWhenIdle(rerender));
    repaintWhenIdle(rerender);
  });
  return detecting;
}

export function redetectSync(ctx: Ctx, rerender: () => void): void {
  detecting = null;
  linkedinSync.state = "unknown";
  repaintWhenIdle(rerender);
  void detectSync(ctx, rerender);
}

export async function recheckExtension(ctx: Ctx, rerender: () => void): Promise<void> {
  if (await detectExtension()) redetectSync(ctx, rerender);
}

export function syncRunning(): boolean {
  return linkedinSync.job?.state === "running";
}

export function syncBusy(): boolean {
  return starting || finishing || syncRunning();
}

export async function runSync(ctx: Ctx, rerender: () => void, options: ManualSyncOptions, auto = false): Promise<void> {
  if (starting) return;
  starting = true;
  const { sync, connections } = ctx.store.state.dataset;
  if (!auto) linkedinSync.autoPaused = "";
  markSyncStart();
  const full = linkedinSync.history && options.messages && needsHistory(sync, auto, Date.now());
  const allCompanies = linkedinSync.companies && needsCompanies(sync, auto, Date.now());
  const since = {
    newestConnectionAt: allCompanies ? "" : sync.newestConnectionAt,
    newestMessageAt: full ? "" : sync.newestMessageAt,
    ...(linkedinSync.companies ? { companies: { all: allCompanies, known: allCompanies ? [] : knownCompanies(connections) } } : {}),
  };
  try {
    const job = await startSync(since, { ...options, quick: auto });
    linkedinSync.autoError = "";
    if (job && auto) autoJobs.add(job.id);
    else if (job) autoJobs.delete(job.id);
    linkedinSync.job = job;
    poll(ctx, rerender);
    repaintWhenIdle(rerender);
  } catch (error) {
    if (auto) {
      linkedinSync.autoError = errorText(error);
      repaintWhenIdle(rerender);
    } else ctx.toast(errorText(error), "error");
  } finally {
    starting = false;
  }
}

export async function stopSync(ctx: Ctx, rerender: () => void): Promise<void> {
  try {
    await cancelSync();
  } catch (error) {
    ctx.toast(errorText(error), "error");
  }
  rerender();
}

export function syncJobLine(job: JobStatus | null): HTMLElement | null {
  if (!job) return null;
  const state = { running: "شغّالة", done: "خلصت", error: "وقفت بخطأ", cancelled: "انلغت" }[job.state];
  return h("div", { class: "job", id: JOB_LINE_ID },
    h("p", {}, badge(state, job.state === "error" ? "bad" : job.state === "done" ? "good" : ""), " ", PHASE_AR[job.phase] ?? job.phase),
    h("p", { class: "muted" }, `أشخاص: ${fmtNumber(job.counts.connections)} · محادثات: ${fmtNumber(job.counts.conversations)} · رسائل: ${fmtNumber(job.counts.messages)}`),
    job.error ? h("p", { class: "error-text" }, arabicError(job.error)) : null,
    job.notes.length > 0 ? h("ul", { class: "notes" }, job.notes.map((n) => h("li", {}, arabicError(n)))) : null,
  );
}
