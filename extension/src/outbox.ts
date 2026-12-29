import { candidateFrom, Graph, inviteRequest, MEMBER_ID, memberIdOf, messageRequest, parseMe, profileLookupUrl, VOYAGER } from "./linkedin";
import type { Candidate, OutboxDraft, OutboxItem, OutboxJob, OutboxKind, OutboxLimits, OutboxResponse, OutboxUsage } from "./protocol";
import { closeTabs, FEED_URL, isFatal, linkedinTab, pageRequest, StopError } from "./tab";

export const OUTBOX_ALARM = "lnt-outbox";

export const LIMITS: Record<OutboxKind, OutboxLimits> = {
  message: { day: 25, week: 100 },
  invite: { day: 20, week: 80 },
};

const TEXT_LIMIT: Record<OutboxKind, number> = { message: 8000, invite: 300 };
const MAX_ITEMS = 50;
const MIN_GAP_MS = 45_000;
const MAX_GAP_MS = 120_000;
const MAX_FAILURES_IN_ROW = 3;
const DAY_MS = 24 * 60 * 60_000;
const SLUG = /^[a-z0-9\-._%]{2,600}$/;
const STOP_KEY = "outboxStop";
const STOPPED = "Stopped by you.";
const UNCONFIRMED = "LinkedIn did not confirm this send. Check on LinkedIn before sending it again.";
const SEARCH_URL = "https://www.linkedin.com/search/results/people/";

const ALREADY_SENT = "Already sent to this person.";
const REFUSED = /^LinkedIn answered [1-4]\d\d\b/;

interface SentEntry {
  kind: OutboxKind;
  at: number;
  to?: string;
  text?: string;
}

let busy = false;
let starting = false;
let ownerId = "";
let stopRequested = false;

const now = (): string => new Date().toISOString();
const randomGap = (): number => MIN_GAP_MS + Math.random() * (MAX_GAP_MS - MIN_GAP_MS);

async function loadOutbox(): Promise<OutboxJob | null> {
  return ((await chrome.storage.local.get("outbox")).outbox as OutboxJob | undefined) ?? null;
}

async function saveOutbox(job: OutboxJob): Promise<void> {
  job.updatedAt = now();
  await chrome.storage.local.set({ outbox: job });
}

async function sentLog(): Promise<SentEntry[]> {
  const log = ((await chrome.storage.local.get("sentLog")).sentLog as SentEntry[] | undefined) ?? [];
  return log.filter((e) => Date.now() - e.at < 7 * DAY_MS);
}

async function recordSent(entry: Omit<SentEntry, "at">): Promise<void> {
  const log = await sentLog();
  log.push({ ...entry, at: Date.now() });
  await chrome.storage.local.set({ sentLog: log });
}

export function alreadySent(log: SentEntry[], kind: OutboxKind, to: string, text: string): boolean {
  return log.some((e) => e.kind === kind && e.to === to && (kind === "invite" || e.text === text));
}

export async function usage(): Promise<Record<OutboxKind, OutboxUsage>> {
  const log = await sentLog();
  const of = (kind: OutboxKind): OutboxUsage => ({
    day: log.filter((e) => e.kind === kind && Date.now() - e.at < DAY_MS).length,
    week: log.filter((e) => e.kind === kind).length,
    limits: LIMITS[kind],
  });
  return { message: of("message"), invite: of("invite") };
}

async function earliestStart(): Promise<number> {
  const last = Math.max(0, ...(await sentLog()).map((e) => e.at));
  return last > 0 ? last + randomGap() : 0;
}

function capReached(u: OutboxUsage): string {
  if (u.day >= u.limits.day) return `Reached today's safe limit of ${u.limits.day}. The rest stays in the list for tomorrow.`;
  if (u.week >= u.limits.week) return `Reached this week's safe limit of ${u.limits.week}. The rest stays in the list for next week.`;
  return "";
}

function sanitizeDrafts(kind: OutboxKind, drafts: unknown): OutboxItem[] {
  const list = Array.isArray(drafts) ? (drafts as Array<Partial<OutboxDraft>>) : [];
  const seen = new Set<string>();
  const out: OutboxItem[] = [];
  for (const d of list) {
    const slug = typeof d.slug === "string" ? d.slug.trim().toLowerCase() : "";
    const memberId = typeof d.memberId === "string" && MEMBER_ID.test(d.memberId) ? d.memberId : "";
    const text = typeof d.text === "string" ? d.text.trim() : "";
    const id = memberId || slug;
    if (!id || (!memberId && !SLUG.test(slug)) || seen.has(id)) continue;
    if (kind === "message" && !text) continue;
    if (text.length > TEXT_LIMIT[kind]) continue;
    seen.add(id);
    out.push({
      key: typeof d.key === "string" ? d.key.slice(0, 200) : id,
      kind,
      slug: memberId ? "" : slug,
      memberId,
      name: typeof d.name === "string" ? d.name.slice(0, 200) : "",
      text,
      state: "pending",
      error: "",
      at: "",
    });
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

async function markSending(job: OutboxJob, item: OutboxItem): Promise<void> {
  await chrome.storage.local.set({ outboxSending: `${job.id}|${item.key}` });
}

async function settleInterrupted(job: OutboxJob): Promise<void> {
  const mark = (await chrome.storage.local.get("outboxSending")).outboxSending as string | undefined;
  if (!mark) return;
  const item = job.items.find((i) => i.state === "pending" && mark === `${job.id}|${i.key}`);
  if (item) {
    item.state = "failed";
    item.error = UNCONFIRMED;
    item.at = now();
    job.nextAt = Date.now() + randomGap();
    await recordSent({ kind: job.kind });
    await saveOutbox(job);
  }
  await chrome.storage.local.remove("outboxSending");
}

export async function startOutbox(kind: OutboxKind, drafts: unknown): Promise<OutboxJob> {
  if (starting) throw new Error("Another send list is still running. Stop it first.");
  starting = true;
  try {
    return await createOutbox(kind, drafts);
  } finally {
    starting = false;
  }
}

async function createOutbox(kind: OutboxKind, drafts: unknown): Promise<OutboxJob> {
  const current = await loadOutbox();
  if (current?.state === "running") throw new Error("Another send list is still running. Stop it first.");
  const items = sanitizeDrafts(kind, drafts);
  if (items.length === 0) throw new Error("There is nothing valid to send.");
  const cap = capReached((await usage())[kind]);
  if (cap) throw new Error(cap);
  const job: OutboxJob = { id: crypto.randomUUID(), kind, state: "running", items, startedAt: now(), updatedAt: now(), nextAt: await earliestStart(), error: "" };
  stopRequested = false;
  ownerId = "";
  await saveOutbox(job);
  await chrome.alarms.create(OUTBOX_ALARM, { periodInMinutes: 0.5 });
  void processOutbox();
  return job;
}

export async function stopOutbox(): Promise<OutboxJob | null> {
  stopRequested = true;
  const job = await loadOutbox();
  if (job?.state === "running") await chrome.storage.local.set({ [STOP_KEY]: job.id });
  if (job?.state === "running" && !busy) {
    await settleInterrupted(job);
    await finish(job, "stopped", STOPPED);
  }
  return job;
}

export async function outboxStatus(): Promise<OutboxResponse> {
  return { ok: true, job: await loadOutbox(), usage: await usage() };
}

function trackingId(): string {
  return String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)));
}

function slugKey(slug: string): string {
  try {
    return decodeURIComponent(slug).normalize("NFC").toLowerCase();
  } catch {
    return slug.toLowerCase();
  }
}

export function recipientId(json: unknown, slug: string): string {
  const ids = new Set<string>();
  for (const obj of new Graph(json).all) {
    const urn = typeof obj.entityUrn === "string" ? obj.entityUrn : "";
    const id = urn.startsWith("urn:li:fsd_profile:") ? memberIdOf(urn) : "";
    if (!id) continue;
    if (typeof obj.publicIdentifier === "string" && slugKey(obj.publicIdentifier) === slugKey(slug)) return id;
    ids.add(id);
  }
  return ids.size === 1 ? [...ids][0]! : "";
}

async function memberIdFor(tabId: number, item: OutboxItem): Promise<string> {
  const id = item.memberId || recipientId(await pageRequest(tabId, profileLookupUrl(slugKey(item.slug)), { retry: false }), item.slug);
  if (!id || id === ownerId) throw new Error("Could not find this person on LinkedIn");
  return id;
}

async function sendOne(tabId: number, job: OutboxJob, item: OutboxItem): Promise<void> {
  const recipient = await memberIdFor(tabId, item);
  if (alreadySent(await sentLog(), item.kind, recipient, item.text)) throw new Error(ALREADY_SENT);
  const request = item.kind === "message" ? messageRequest(ownerId, recipient, item.text, crypto.randomUUID(), trackingId()) : inviteRequest(recipient, item.text);
  if (stopRequested) throw new StopError(STOPPED);
  await markSending(job, item);
  try {
    await pageRequest(tabId, request.url, { method: "POST", body: request.body, retry: false });
  } catch (error) {
    if (isFatal(error) || (error instanceof Error && REFUSED.test(error.message))) throw error;
    await recordSent({ kind: job.kind });
    throw new Error(UNCONFIRMED);
  }
  await recordSent({ kind: job.kind, to: recipient, text: item.text });
}

async function finish(job: OutboxJob, state: "done" | "stopped", error = ""): Promise<void> {
  job.state = state;
  job.error = error;
  await saveOutbox(job);
  await chrome.storage.local.remove(STOP_KEY);
  await chrome.alarms.clear(OUTBOX_ALARM);
  await closeTabs("outbox");
}

export async function processOutbox(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await sendNext();
    const job = stopRequested ? await loadOutbox() : null;
    if (job?.state === "running") await finish(job, "stopped", STOPPED);
  } finally {
    busy = false;
  }
}

async function sendNext(): Promise<void> {
  const job = await loadOutbox();
  if (!job || job.state !== "running") return;
  await settleInterrupted(job);
  stopRequested ||= (await chrome.storage.local.get(STOP_KEY))[STOP_KEY] === job.id;
  if (stopRequested) return;
  const item = job.items.find((i) => i.state === "pending");
  if (!item) return finish(job, "done");
  if (Date.now() < job.nextAt) return;
  const cap = capReached((await usage())[job.kind]);
  if (cap) return finish(job, "stopped", cap);

  try {
    const tabId = await linkedinTab(FEED_URL, "outbox");
    ownerId ||= parseMe(await pageRequest(tabId, `${VOYAGER}/me`, { retry: false })).memberId;
    if (!ownerId) throw new Error("Could not read your own LinkedIn profile");
    await sendOne(tabId, job, item);
    item.state = "sent";
    item.at = now();
    if (!job.items.some((i) => i.state === "pending")) return await finish(job, "done");
    job.nextAt = Date.now() + randomGap();
    await saveOutbox(job);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isFatal(error)) return await finish(job, "stopped", message);
    item.state = "failed";
    item.error = message;
    item.at = now();
    const recent = job.items.filter((i) => i.state !== "pending" && i.error !== ALREADY_SENT).slice(-MAX_FAILURES_IN_ROW);
    if (recent.length === MAX_FAILURES_IN_ROW && recent.every((i) => i.state === "failed")) {
      return await finish(job, "stopped", `Stopped after ${MAX_FAILURES_IN_ROW} failed sends in a row: ${message}`);
    }
    if (!job.items.some((i) => i.state === "pending")) return await finish(job, "done");
    job.nextAt = Date.now() + randomGap();
    await saveOutbox(job);
  } finally {
    await chrome.storage.local.remove("outboxSending");
  }
}

export async function readCandidates(): Promise<{ url: string; candidates: Candidate[] }> {
  const tabs = await chrome.tabs.query({ url: `${SEARCH_URL}*` });
  const tab = tabs.find((t) => t.active) ?? tabs.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (tab?.id === undefined) throw new Error("Open a LinkedIn people search in this browser first.");
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: () => {
      const out: Array<{ id: string; name: string; headline: string; degree: string }> = [];
      const seen = new Set<string>();
      const read = new Set<Element>();
      for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href*="/in/"]'))) {
        const match = /\/in\/([^/?#]+)/.exec(a.href);
        const item = a.closest("li");
        if (!match?.[1] || !item || read.has(item)) continue;
        const id = match[1];
        if (seen.has(id)) continue;
        const name = (a.querySelector('span[aria-hidden="true"]')?.textContent ?? a.textContent ?? "").trim();
        if (!name) continue;
        const text = item.innerText;
        const degree = /\b(1st|2nd|3rd\+?)\b/.exec(text)?.[1] ?? "";
        const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
        const after = lines.findIndex((l) => /\b(1st|2nd|3rd\+?)\b/.test(l));
        const headline = lines.slice(after + 1).find((l) => l !== name && !/^(•|view |connect$|message$|follow$|pending$)/i.test(l) && !/\b(1st|2nd|3rd)\b/.test(l)) ?? "";
        seen.add(id);
        read.add(item);
        out.push({ id, name, headline, degree });
      }
      return out;
    },
  });
  const raw = (injection?.result as Array<{ id: string; name: string; headline: string; degree: string }> | undefined) ?? [];
  const candidates = raw.map(candidateFrom).filter((c): c is Candidate => c !== null).slice(0, 100);
  return { url: tab.url ?? SEARCH_URL, candidates };
}
