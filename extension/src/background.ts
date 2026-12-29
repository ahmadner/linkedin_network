import {
  categoryPageUrl, companiesUrl, CONNECTION_ENDPOINTS, conversationsPageUrl, findGraphqlUrls, graphqlFailed, messagesUrl, nextCursorOf, parseConnections, parseConversations, parseCurrentCompanies,
  parseMe, parseMessages, pickMessengerQueries, threadPageUrl, VOYAGER, type MessengerQueries, type ParsedConversation, type QueryIds,
} from "./linkedin";
import type { BridgedRequest, CollectedConnection, CollectedMessage, ErrorResponse, JobStatus, Request, SyncOptions, SyncSince } from "./protocol";
import { allConnections, clearCollected, count, loadJob, loadPostsJob, page, putConnections, putMessages, saveJob } from "./store";
import { companyTargets, dayBefore, messagesSinceMs, sanitizeOptions, sanitizeSince } from "./options";
import { OUTBOX_ALARM, outboxStatus, processOutbox, readCandidates, startOutbox, stopOutbox } from "./outbox";
import { cancelPosts, POSTS_ALARM, runPostsJob, startPosts } from "./postsSync";
import { AuthError, closeTabs, FEED_URL, isFatal, linkedinTab as sharedLinkedinTab, messengerQueryNames, openTab as openSharedTab, pageRequest, resourceUrls, sleep, StopError } from "./tab";

declare const __TOOL_ORIGINS__: string[];
declare const __TOOL_PREFIXES__: string[];

const ALARM = "lnt-resume";
const MESSAGING_URL = "https://www.linkedin.com/messaging/";
const MAX_CONNECTION_PAGES = 1000;
const MAX_THREAD_FAILURES = 5;
const RESUME_WINDOW_MS = 30 * 60_000;
const QUERY_ATTEMPTS = 4;
const RECENT_CATEGORIES = ["PRIMARY_INBOX", "SECONDARY_INBOX"];
const ALL_CATEGORIES = [...RECENT_CATEGORIES, "INMAIL", "ARCHIVED"];
const COMPANY_BATCH = 20;
const MAX_COMPANY_FAILURES = 3;
const GRAPHQL_PATTERN = "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql*";

let running = false;
let cancelRequested = false;

const politeDelay = (): Promise<void> => sleep(1200 + Math.random() * 1300);
const now = (): string => new Date().toISOString();
const pageFetch = (tabId: number, url: string): Promise<unknown> => pageRequest(tabId, url, { stop: () => cancelRequested });
const openTab = (url: string): Promise<number> => openSharedTab(url, "sync");
const linkedinTab = (url: string): Promise<number> => sharedLinkedinTab(url, "sync");

function newJob(since: SyncSince, options: SyncOptions): JobStatus {
  return {
    id: crypto.randomUUID(),
    state: "running",
    phase: "starting",
    startedAt: now(),
    updatedAt: now(),
    finishedAt: "",
    since,
    options,
    owner: { name: "", slug: "", memberId: "" },
    counts: { connections: 0, conversations: 0, messages: 0 },
    cursor: { connectionsStart: 0, conversationsBefore: 0, conversationIndex: 0, companyIndex: 0 },
    notes: [],
    error: "",
  };
}

async function save(job: JobStatus): Promise<void> {
  job.updatedAt = now();
  await saveJob(job);
}

function note(job: JobStatus, text: string): void {
  if (!job.notes.includes(text)) job.notes.push(text);
}

async function syncConnections(job: JobStatus, tabId: number): Promise<void> {
  let endpoint = -1;
  for (let pages = 0; pages < MAX_CONNECTION_PAGES; pages += 1) {
    let items: CollectedConnection[] = [];
    if (endpoint < 0) {
      for (let i = 0; i < CONNECTION_ENDPOINTS.length; i += 1) {
        try {
          items = parseConnections(await pageFetch(tabId, CONNECTION_ENDPOINTS[i]!(job.cursor.connectionsStart)));
        } catch (error) {
          if (isFatal(error)) throw error;
          continue;
        }
        if (items.length > 0 || i === CONNECTION_ENDPOINTS.length - 1) {
          endpoint = i;
          break;
        }
      }
      if (endpoint < 0) throw new Error("LinkedIn connection endpoints did not answer. LinkedIn may have changed them.");
    } else {
      items = parseConnections(await pageFetch(tabId, CONNECTION_ENDPOINTS[endpoint]!(job.cursor.connectionsStart)));
    }
    if (items.length === 0) return;
    await putConnections(items);
    job.counts.connections = await count("connections");
    job.cursor.connectionsStart += items.length;
    await save(job);
    const since = dayBefore(job.since.newestConnectionAt);
    if (!job.options.photos && since && items.every((c) => c.connectedAt !== "" && c.connectedAt < since)) return;
    await politeDelay();
  }
  note(job, "Stopped connections after the safety page limit");
}

async function readCompanies(job: JobStatus, tabId: number): Promise<boolean> {
  const targets = companyTargets(await allConnections(), job.since);
  let failures = 0;
  let skipped = 0;
  for (let i = job.cursor.companyIndex ?? 0; i < targets.length; i += COMPANY_BATCH) {
    const batch = targets.slice(i, i + COMPANY_BATCH);
    try {
      const found = parseCurrentCompanies(await pageFetch(tabId, companiesUrl(batch.map((c) => c.memberId))));
      const read = batch.flatMap((c) => {
        const companies = found.get(c.memberId);
        return companies ? [{ ...c, companies }] : [];
      });
      if (read.length === 0) throw new Error("LinkedIn returned no work history");
      await putConnections(read);
      failures = 0;
      skipped += batch.length - read.length;
    } catch (error) {
      if (isFatal(error) && !(error instanceof AuthError)) throw error;
      failures += 1;
      skipped += batch.length;
      if (failures >= MAX_COMPANY_FAILURES || error instanceof AuthError) {
        note(job, `Current companies were not fully read: ${error instanceof Error ? error.message : String(error)}. People were still synced.`);
        return false;
      }
    }
    job.cursor.companyIndex = i + COMPANY_BATCH;
    await save(job);
    await politeDelay();
  }
  if (skipped > 0) note(job, `Current companies could not be read for ${skipped} people.`);
  return true;
}

async function loadConversations(): Promise<ParsedConversation[]> {
  const stored = await chrome.storage.local.get("conversations");
  return (stored.conversations as ParsedConversation[] | undefined) ?? [];
}

async function storedQueryIds(): Promise<QueryIds> {
  const stored = (await chrome.storage.local.get("queryIds")).queryIds as Partial<QueryIds> | undefined;
  return { conversations: stored?.conversations ?? "", messages: stored?.messages ?? "" };
}

async function rememberQueryIds(found: QueryIds): Promise<QueryIds> {
  const stored = await storedQueryIds();
  const ids = { conversations: found.conversations || stored.conversations, messages: found.messages || stored.messages };
  if (ids.conversations !== stored.conversations || ids.messages !== stored.messages) await chrome.storage.local.set({ queryIds: ids });
  return ids;
}

async function discoverQueryIds(tabId: number): Promise<QueryIds> {
  return rememberQueryIds(findGraphqlUrls(await resourceUrls(tabId)));
}

async function freshQueryIds(dropStored: boolean): Promise<{ tabId: number; ids: QueryIds }> {
  const tabId = await openTab(MESSAGING_URL);
  await sleep(4000);
  const found = findGraphqlUrls(await resourceUrls(tabId));
  if (!dropStored) return { tabId, ids: await rememberQueryIds(found) };
  await chrome.storage.local.set({ queryIds: found });
  return { tabId, ids: found };
}

async function storedQueries(): Promise<MessengerQueries | null> {
  return ((await chrome.storage.local.get("messengerQueries")).messengerQueries as MessengerQueries | undefined) ?? null;
}

async function discoverQueries(tabId: number): Promise<MessengerQueries | null> {
  for (let attempt = 0; attempt < QUERY_ATTEMPTS; attempt += 1) {
    if (cancelRequested) throw new StopError("cancelled");
    const queries = pickMessengerQueries(await messengerQueryNames(tabId));
    if (queries) {
      await chrome.storage.local.set({ messengerQueries: queries });
      return queries;
    }
    await sleep(2000);
  }
  return null;
}

async function graphql(tabId: number, url: string): Promise<unknown> {
  const body = await pageFetch(tabId, url);
  if (graphqlFailed(body)) throw new Error("LinkedIn did not accept the messages request");
  return body;
}

async function keepConversationPage(job: JobStatus, conversations: Map<string, ParsedConversation>, body: unknown, sinceMs: number): Promise<ParsedConversation[]> {
  const items = parseConversations(body);
  for (const c of items) conversations.set(c.urn, c);
  const inline = parseMessages(body, new Map(items.map((c) => [c.urn, c])), job.owner).filter((m) => Date.parse(m.at) > sinceMs);
  if (inline.length > 0) await putMessages(inline);
  job.counts.conversations = conversations.size;
  job.counts.messages = await count("messages");
  await chrome.storage.local.set({ conversations: [...conversations.values()] });
  return items;
}

async function startThreads(job: JobStatus): Promise<void> {
  job.phase = "messages";
  job.cursor.conversationIndex = 0;
  await save(job);
}

async function readCategories(job: JobStatus, tabId: number, queries: MessengerQueries, sinceMs: number): Promise<void> {
  job.phase = "conversations";
  const conversations = new Map((await loadConversations()).map((c) => [c.urn, c]));
  for (const category of sinceMs > 0 ? RECENT_CATEGORIES : ALL_CATEGORIES) {
    const seen = new Set<string>();
    let cursor = "";
    while (seen.size < job.options.maxConversations) {
      const body = await graphql(tabId, categoryPageUrl(queries, job.owner.memberId, category, cursor));
      const items = await keepConversationPage(job, conversations, body, sinceMs);
      const fresh = items.filter((c) => !seen.has(c.urn));
      for (const c of items) seen.add(c.urn);
      await save(job);
      await politeDelay();
      cursor = nextCursorOf(body);
      if (!cursor || fresh.length === 0 || items.some((c) => c.lastActivityAt <= sinceMs)) break;
    }
    if (seen.size >= job.options.maxConversations) note(job, `Stopped at ${job.options.maxConversations} conversations`);
  }
  await startThreads(job);
}

async function syncByQueries(job: JobStatus, tabId: number, queries: MessengerQueries, sinceMs: number): Promise<void> {
  if (job.phase !== "messages") await readCategories(job, tabId, queries, sinceMs);
  const complete = await readThreads(job, sinceMs, (urn) => graphql(tabId, threadPageUrl(queries, urn)));
  job.history = sinceMs === 0 && complete;
}

async function syncWithQueries(job: JobStatus, sinceMs: number): Promise<boolean> {
  if (!job.owner.memberId) return false;
  const stored = await storedQueries();
  let tabId = await linkedinTab(FEED_URL);
  if (stored) {
    try {
      await syncByQueries(job, tabId, stored, sinceMs);
      return true;
    } catch (error) {
      if (isFatal(error)) throw error;
      await chrome.storage.local.remove("messengerQueries");
    }
  }
  let queries = await discoverQueries(tabId);
  if (!queries) {
    tabId = await linkedinTab(MESSAGING_URL);
    queries = await discoverQueries(tabId);
  }
  if (!queries) return false;
  try {
    await syncByQueries(job, tabId, queries, sinceMs);
    return true;
  } catch (error) {
    if (isFatal(error)) throw error;
    await chrome.storage.local.remove("messengerQueries");
    return false;
  }
}

async function readConversations(job: JobStatus, tabId: number, ids: QueryIds, sinceMs: number): Promise<void> {
  job.phase = "conversations";
  const conversations = new Map((await loadConversations()).map((c) => [c.urn, c]));
  let before = job.cursor.conversationsBefore;
  while (conversations.size < job.options.maxConversations) {
    const body = await pageFetch(tabId, conversationsPageUrl(ids.conversations, before));
    const known = new Set(conversations.keys());
    const pageItems = await keepConversationPage(job, conversations, body, sinceMs);
    const fresh = pageItems.filter((c) => !known.has(c.urn));
    const oldest = pageItems[pageItems.length - 1]?.lastActivityAt ?? 0;
    if (oldest === 0 || oldest <= sinceMs) break;
    if (fresh.length === 0) {
      note(job, "LinkedIn stopped returning older conversations, so some older threads may be missing.");
      break;
    }
    before = oldest - 1;
    job.cursor.conversationsBefore = before;
    await save(job);
    await politeDelay();
  }
  if (conversations.size >= job.options.maxConversations) note(job, `Stopped at ${job.options.maxConversations} conversations`);
  await startThreads(job);
}

async function readThreads(job: JobStatus, sinceMs: number, fetchThread: (conversationUrn: string) => Promise<unknown>): Promise<boolean> {
  const changed = (await loadConversations()).filter((c) => c.lastActivityAt > sinceMs);
  const byUrn = new Map(changed.map((c) => [c.urn, c]));
  let failures = 0;
  let skipped = 0;
  for (let i = job.cursor.conversationIndex; i < changed.length; i += 1) {
    const conv = changed[i]!;
    try {
      const items: CollectedMessage[] = parseMessages(await fetchThread(conv.urn), byUrn, job.owner, conv.urn).filter((m) => Date.parse(m.at) > sinceMs);
      if (items.length > 0) await putMessages(items);
      failures = 0;
    } catch (error) {
      if (isFatal(error)) throw error;
      failures += 1;
      skipped += 1;
      if (failures >= MAX_THREAD_FAILURES) {
        note(job, `Stopped reading full threads after ${MAX_THREAD_FAILURES} failed requests in a row (${error instanceof Error ? error.message : String(error)}). The latest message of each conversation was still saved.`);
        return false;
      }
    }
    job.cursor.conversationIndex = i + 1;
    job.counts.messages = await count("messages");
    await save(job);
    await politeDelay();
  }
  if (skipped > 0) note(job, `${skipped} conversations could not be read in full and were skipped.`);
  return true;
}

async function syncMessages(job: JobStatus): Promise<void> {
  const sinceMs = messagesSinceMs(job.since.newestMessageAt, job.options.quick === true);
  if (await syncWithQueries(job, sinceMs)) return;
  let tabId = await linkedinTab(MESSAGING_URL);
  await sleep(4000);
  let ids = await discoverQueryIds(tabId);
  if (!ids.conversations || !ids.messages) ({ tabId, ids } = await freshQueryIds(false));
  if (!ids.conversations) {
    note(job, "Message history was not read: LinkedIn messaging did not load in the background tab. Open linkedin.com/messaging once in this browser, then sync again.");
    return;
  }

  if (job.phase !== "messages") {
    try {
      await readConversations(job, tabId, ids, sinceMs);
    } catch (error) {
      if (isFatal(error)) throw error;
      ({ tabId, ids } = await freshQueryIds(true));
      if (!ids.conversations) throw error;
      job.cursor.conversationsBefore = 0;
      await chrome.storage.local.remove("conversations");
      await readConversations(job, tabId, ids, sinceMs);
    }
  }

  if (!ids.messages) {
    note(job, "Only the latest message of each conversation was read. Open any conversation on linkedin.com/messaging, then sync again for full threads.");
    return;
  }
  await readThreads(job, sinceMs, (urn) => pageFetch(tabId, messagesUrl(ids.messages, urn)));
}

async function runJob(): Promise<void> {
  if (running) return;
  const job = await loadJob();
  if (!job || job.state !== "running") return;
  running = true;
  cancelRequested = false;
  try {
    const tabId = await linkedinTab(FEED_URL);
    if (job.phase === "starting" || job.phase === "profile") {
      job.phase = "profile";
      job.owner = parseMe(await pageFetch(tabId, `${VOYAGER}/me`));
      job.phase = "connections";
      await save(job);
    }
    if (job.phase === "connections") {
      await syncConnections(job, tabId);
      job.phase = "companies";
      await save(job);
    }
    if (job.phase === "companies") {
      const complete = await readCompanies(job, tabId);
      job.companies = job.since.companies?.all === true && complete;
      job.phase = job.options.messages ? "discovery" : "finished";
      await save(job);
    }
    if (job.phase === "discovery" || job.phase === "conversations" || job.phase === "messages") {
      try {
        await syncMessages(job);
      } catch (error) {
        if (isFatal(error)) throw error;
        note(job, `Messages were not fully read: ${error instanceof Error ? error.message : String(error)}. People were still synced.`);
      }
    }
    job.phase = "finished";
    job.state = "done";
    job.finishedAt = now();
  } catch (error) {
    job.state = error instanceof StopError ? "cancelled" : "error";
    job.error = error instanceof StopError ? "" : error instanceof Error ? error.message : String(error);
  } finally {
    running = false;
    await save(job);
    if (job.state !== "running") await closeTabs("sync");
    if (job.state !== "running") await chrome.alarms.clear(ALARM);
  }
}

function sameSince(a: SyncSince, b: SyncSince): boolean {
  return a.newestConnectionAt === b.newestConnectionAt && a.newestMessageAt === b.newestMessageAt && a.companies?.all === b.companies?.all;
}

function resumable(previous: JobStatus | null, since: SyncSince): previous is JobStatus {
  if (!previous || previous.state === "done" || !sameSince(previous.since, since)) return false;
  if (previous.state === "running") return true;
  return Date.now() - Date.parse(previous.updatedAt) < RESUME_WINDOW_MS;
}

async function start(since: SyncSince, options: SyncOptions): Promise<JobStatus> {
  const previous = await loadJob();
  let job: JobStatus;
  if (resumable(previous, since)) {
    job = { ...previous, state: "running", error: "", options };
  } else {
    if (running) throw new Error("A sync is already running");
    await clearCollected();
    await chrome.storage.local.remove("conversations");
    job = newJob(since, options);
  }
  await save(job);
  await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void runJob();
  return job;
}

async function handle(request: Request): Promise<unknown> {
  switch (request.type) {
    case "hello":
      return { ok: true, version: chrome.runtime.getManifest().version, job: await loadJob(), features: ["posts", "history", "companies"], postsJob: await loadPostsJob() };
    case "status":
      return { ok: true, job: await loadJob() };
    case "start":
      return { ok: true, job: await start(sanitizeSince(request.since), sanitizeOptions(request.options)) };
    case "cancel": {
      cancelRequested = true;
      const job = await loadJob();
      if (job && job.state === "running" && !running) {
        job.state = "cancelled";
        await save(job);
      }
      return { ok: true, job };
    }
    case "fetch": {
      const part = request.part === "messages" || request.part === "posts" ? request.part : "connections";
      const limit = Math.min(Math.max(1, Number(request.limit) || 500), 2000);
      const offset = Math.max(0, Number(request.offset) || 0);
      return { ok: true, items: await page(part, offset, limit), total: await count(part) };
    }
    case "posts-start":
      return { ok: true, job: await startPosts(typeof request.since === "string" ? request.since : "") };
    case "posts-status":
      return { ok: true, job: await loadPostsJob() };
    case "posts-cancel":
      return { ok: true, job: await cancelPosts() };
    case "clear":
      await clearCollected();
      return { ok: true };
    case "outbox-start":
      await startOutbox(request.kind === "invite" ? "invite" : "message", request.items);
      return outboxStatus();
    case "outbox-status":
      return outboxStatus();
    case "outbox-cancel":
      await stopOutbox();
      return outboxStatus();
    case "candidates":
      return { ok: true, ...(await readCandidates()) };
    default:
      return { ok: false, error: "Unknown request" } satisfies ErrorResponse;
  }
}

function respond(request: Request, sendResponse: (r: unknown) => void): true {
  handle(request)
    .then(sendResponse)
    .catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) } satisfies ErrorResponse));
  return true;
}

chrome.runtime.onMessageExternal.addListener((request: Request, sender, sendResponse) => {
  if (!sender.origin || !__TOOL_ORIGINS__.includes(sender.origin) || !fromTool(sender.url)) {
    sendResponse({ ok: false, error: "This page is not allowed to use the extension" } satisfies ErrorResponse);
    return false;
  }
  return respond(request, sendResponse);
});

function fromTool(url = ""): boolean {
  return __TOOL_PREFIXES__.some((prefix) => url.startsWith(prefix));
}

function isBridged(message: unknown): message is BridgedRequest {
  const m = message as Partial<BridgedRequest> | null;
  return typeof m === "object" && m !== null && m.bridge === true && typeof m.request?.type === "string";
}

chrome.runtime.onMessage.addListener((message: Request | BridgedRequest, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (isBridged(message)) {
    if (!sender.tab || !fromTool(sender.url)) {
      sendResponse({ ok: false, error: "This page is not allowed to use the extension" } satisfies ErrorResponse);
      return false;
    }
    return respond(message.request, sendResponse);
  }
  if (message.type !== "status" && message.type !== "cancel" && message.type !== "posts-status") return false;
  return respond(message, sendResponse);
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const found = findGraphqlUrls([details.url]);
    if (found.conversations || found.messages) void rememberQueryIds(found);
    return undefined;
  },
  { urls: [GRAPHQL_PATTERN], types: ["xmlhttprequest"] },
);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void runJob();
  if (alarm.name === OUTBOX_ALARM) void processOutbox();
  if (alarm.name === POSTS_ALARM) void runPostsJob();
});

chrome.runtime.onStartup.addListener(() => {
  void runJob();
  void processOutbox();
  void runPostsJob();
});
