import {
  categoryPageUrl, companiesUrl, CONNECTION_ENDPOINTS, conversationsPageUrl, findGraphqlUrls, graphqlFailed, messagesUrl, nextCursorOf, pageRows, parseConnections, parseConversations, parseCurrentCompanies,
  parseMe, parseMessages, pickMessengerQueries, threadPageUrl, VOYAGER, type MessengerQueries, type ParsedConversation, type QueryIds, type SlugIndex,
} from "./linkedin";
import type { BridgedRequest, CollectedConnection, CollectedMessage, ErrorResponse, JobStatus, Request, SyncOptions, SyncSince } from "./protocol";
import { allConnections, clearCollected, count, knownSlugs, loadJob, loadPostsJob, page, putConnections, putMessages, saveJob } from "./store";
import { companyTargets, dayBefore, HOUR_MS, messagesSinceMs, nextUnread, resumeWindowMs, sanitizeOptions, sanitizeSince, withUnread, type UnreadThread } from "./options";
import { OUTBOX_ALARM, outboxStatus, processOutbox, readCandidates, startOutbox, stopOutbox } from "./outbox";
import { cancelPosts, POSTS_ALARM, runPostsJob, startPosts } from "./postsSync";
import { AuthError, closeTabs, FEED_URL, isFatal, linkedinTab as sharedLinkedinTab, messengerQueryNames, openTab as openSharedTab, pageRequest, resourceUrls, sleep, StopError } from "./tab";

declare const __TOOL_ORIGINS__: string[];
declare const __TOOL_PREFIXES__: string[];

const ALARM = "lnt-resume";
const MESSAGING_URL = "https://www.linkedin.com/messaging/";
const MAX_CONNECTION_PAGES = 1000;
const MAX_THREAD_FAILURES = 5;
const MAX_UNREADABLE_PAGES = 3;
const QUERY_ATTEMPTS = 4;
const RECENT_CATEGORIES = ["PRIMARY_INBOX", "SECONDARY_INBOX"];
const ALL_CATEGORIES = [...RECENT_CATEGORIES, "INMAIL", "ARCHIVED"];
const COMPANY_BATCH = 20;
const COMPANY_RETRY_BATCH = 5;
const MAX_COMPANY_FAILURES = 3;
const GRAPHQL_PATTERN = "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql*";

let running = false;
let cancelRequested = false;
let slugs: SlugIndex = new Map();
let starting: Promise<unknown> = Promise.resolve();

const politeDelay = (): Promise<void> => sleep(1200 + Math.random() * 1300);
const now = (): string => new Date().toISOString();
const pageFetch = (tabId: number, url: string): Promise<unknown> => pageRequest(tabId, url, { stop: () => cancelRequested, owner: "sync" });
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

interface FirstPage {
  endpoint: number;
  body: unknown;
}

async function findConnections(tabId: number, start: number): Promise<FirstPage> {
  let answered: FirstPage | null = null;
  for (const [endpoint, url] of CONNECTION_ENDPOINTS.entries()) {
    try {
      const body = await pageFetch(tabId, url(start));
      if (parseConnections(body).length > 0) return { endpoint, body };
      answered ??= { endpoint, body };
    } catch (error) {
      if (isFatal(error)) throw error;
    }
  }
  if (!answered) throw new Error("LinkedIn connection endpoints did not answer. LinkedIn may have changed them.");
  return answered;
}

async function syncConnections(job: JobStatus, tabId: number): Promise<void> {
  job.allPeople ??= !(await chrome.storage.local.get("peopleIndexed")).peopleIndexed;
  const since = job.options.photos || job.allPeople ? "" : dayBefore(job.since.newestConnectionAt);
  let endpoint = -1;
  let unreadable = 0;
  for (let pages = 0; pages < MAX_CONNECTION_PAGES; pages += 1) {
    let body: unknown;
    if (endpoint < 0) ({ endpoint, body } = await findConnections(tabId, job.cursor.connectionsStart));
    else body = await pageFetch(tabId, CONNECTION_ENDPOINTS[endpoint]!(job.cursor.connectionsStart));
    const items = parseConnections(body);
    const rows = Math.max(items.length, pageRows(body));
    if (rows === 0) {
      if (job.cursor.connectionsStart === 0) note(job, "LinkedIn returned no connections, so people were not updated.");
      else if (job.allPeople) await chrome.storage.local.set({ peopleIndexed: true });
      return;
    }
    unreadable = items.length > 0 ? 0 : unreadable + 1;
    if (unreadable >= MAX_UNREADABLE_PAGES) throw new Error("LinkedIn connection endpoints did not answer in a known format. LinkedIn may have changed them.");
    await putConnections(items);
    job.counts.connections = await count("connections");
    job.cursor.connectionsStart += rows;
    await save(job);
    if (since && items.length > 0 && items.every((c) => c.connectedAt !== "" && c.connectedAt < since)) return;
    await politeDelay();
  }
  note(job, "Stopped connections after the safety page limit");
}

async function readCompanyBatch(tabId: number, batch: CollectedConnection[]): Promise<number> {
  const found = parseCurrentCompanies(await pageFetch(tabId, companiesUrl(batch.map((c) => c.memberId))));
  const read = batch.flatMap((c) => {
    const companies = found.get(c.memberId);
    return companies ? [{ ...c, companies }] : [];
  });
  if (read.length === 0) throw new Error("LinkedIn returned no work history");
  await putConnections(read);
  return batch.length - read.length;
}

async function readCompanies(job: JobStatus, tabId: number): Promise<boolean> {
  const targets = companyTargets(await allConnections(), job.since);
  let failures = 0;
  let skipped = 0;
  for (;;) {
    const index = job.cursor.companyIndex ?? 0;
    const retry = job.cursor.retryCompanies ?? [];
    const retrying = index >= targets.length;
    const retryIds = retry.slice(0, COMPANY_RETRY_BATCH);
    const batch = retrying ? targets.filter((c) => retryIds.includes(c.memberId)) : targets.slice(index, index + COMPANY_BATCH);
    if (batch.length === 0) break;
    try {
      skipped += await readCompanyBatch(tabId, batch);
      failures = 0;
    } catch (error) {
      if (isFatal(error) && !(error instanceof AuthError)) throw error;
      failures += 1;
      if (failures >= MAX_COMPANY_FAILURES || error instanceof AuthError) {
        note(job, `Current companies were not fully read: ${error instanceof Error ? error.message : String(error)}. People were still synced.`);
        return false;
      }
      if (retrying) skipped += batch.length;
      else job.cursor.retryCompanies = [...retry, ...batch.map((c) => c.memberId)];
    }
    if (retrying) job.cursor.retryCompanies = retry.slice(COMPANY_RETRY_BATCH);
    else job.cursor.companyIndex = index + COMPANY_BATCH;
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
  return findGraphqlUrls([stored?.conversations ?? "", stored?.messages ?? ""]);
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
  const inline = parseMessages(body, new Map(items.map((c) => [c.urn, c])), job.owner, "", slugs).filter((m) => Date.parse(m.at) > sinceMs);
  if (inline.length > 0) await putMessages(inline);
  job.counts.conversations = conversations.size;
  job.counts.messages = await count("messages");
  await chrome.storage.local.set({ conversations: [...conversations.values()] });
  return items;
}

async function startThreads(job: JobStatus, allCategories: boolean): Promise<void> {
  job.phase = "messages";
  job.cursor.conversationIndex = 0;
  job.cursor.retryThreads = [];
  job.cursor.allCategories = allCategories;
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
  await startThreads(job, sinceMs === 0);
}

async function syncByQueries(job: JobStatus, tabId: number, queries: MessengerQueries, sinceMs: number): Promise<void> {
  if (job.phase !== "messages") await readCategories(job, tabId, queries, sinceMs);
  await readThreads(job, sinceMs, (urn) => graphql(tabId, threadPageUrl(queries, urn)));
  job.history = sinceMs === 0 && job.cursor.allCategories === true;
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
  const seen = new Set<string>();
  let before = job.cursor.conversationsBefore;
  while (conversations.size < job.options.maxConversations) {
    const body = await graphql(tabId, conversationsPageUrl(ids.conversations, before));
    const pageItems = await keepConversationPage(job, conversations, body, sinceMs);
    const fresh = pageItems.filter((c) => !seen.has(c.urn));
    for (const c of pageItems) seen.add(c.urn);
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
  await startThreads(job, false);
}

interface UnreadStore {
  threads: UnreadThread[];
  conversations: ParsedConversation[];
}

async function storedUnread(): Promise<UnreadStore> {
  return ((await chrome.storage.local.get("unreadThreads")).unreadThreads as UnreadStore | undefined) ?? { threads: [], conversations: [] };
}

async function keepUnread(job: JobStatus): Promise<void> {
  if (!job.unreadThreads) return;
  const previous = await storedUnread();
  const known = new Map([...previous.conversations, ...(await loadConversations())].map((c) => [c.urn, c]));
  const threads = nextUnread(previous.threads, job.unreadThreads, job.cursor.threadsFrom ?? 0).filter((t) => known.has(t.urn));
  await chrome.storage.local.set({ unreadThreads: { threads, conversations: threads.map((t) => known.get(t.urn)!) } satisfies UnreadStore });
}

async function readThreads(job: JobStatus, sinceMs: number, fetchThread: (conversationUrn: string) => Promise<unknown>): Promise<void> {
  const unread = await storedUnread();
  const from = new Map(unread.threads.map((t) => [t.urn, Math.min(t.from, sinceMs)]));
  const recent = (await loadConversations()).filter((c) => c.lastActivityAt > sinceMs);
  const recentUrns = new Set(recent.map((c) => c.urn));
  const changed = [...recent, ...unread.conversations.filter((c) => !recentUrns.has(c.urn))];
  const byUrn = new Map(changed.map((c) => [c.urn, c]));
  const lost: string[] = [];
  let read = 0;
  let failures = 0;
  for (;;) {
    const index = job.cursor.conversationIndex;
    const retry = job.cursor.retryThreads ?? [];
    const retrying = index >= changed.length;
    const urn = retrying ? retry[0] : changed[index]!.urn;
    if (!urn) break;
    let failure = "";
    try {
      const items: CollectedMessage[] = parseMessages(await fetchThread(urn), byUrn, job.owner, urn, slugs).filter((m) => Date.parse(m.at) > (from.get(urn) ?? sinceMs));
      if (items.length > 0) await putMessages(items);
      read += 1;
      failures = 0;
    } catch (error) {
      if (isFatal(error)) throw error;
      failure = error instanceof Error ? error.message : String(error);
      failures += 1;
      if (retrying) lost.push(urn);
      else job.cursor.retryThreads = [...retry, urn];
    }
    if (retrying) job.cursor.retryThreads = retry.slice(1);
    else job.cursor.conversationIndex = index + 1;
    const last = retrying && retry.length === 1;
    if (failure && (failures >= MAX_THREAD_FAILURES || (last && read === 0 && recentUrns.has(urn)))) {
      job.cursor.retryThreads = [...lost, ...(job.cursor.retryThreads ?? [])];
      await save(job);
      throw new Error(`full threads failed ${failures} times in a row (${failure})`);
    }
    if (index + 1 === changed.length) failures = 0;
    job.counts.messages = await count("messages");
    await save(job);
    await politeDelay();
  }
  job.cursor.threadsFrom = sinceMs;
  job.unreadThreads = lost;
  if (lost.length > 0) note(job, `${lost.length} conversations could not be read in full and were skipped.`);
}

async function syncMessages(job: JobStatus): Promise<void> {
  const { messagesFrom } = await chrome.storage.local.get("messagesFrom");
  const sinceMs = withUnread(messagesSinceMs(job.since.newestMessageAt, job.options.quick === true), Number(messagesFrom) || 0, Date.now());
  slugs = await knownSlugs();
  const nextFrom = Date.parse(job.startedAt) - HOUR_MS;
  job.messagesFrom = sinceMs || nextFrom;
  if (await readMessages(job, sinceMs)) job.messagesFrom = nextFrom;
}

async function readMessages(job: JobStatus, sinceMs: number): Promise<boolean> {
  if (await syncWithQueries(job, sinceMs)) return true;
  let tabId = await linkedinTab(MESSAGING_URL);
  await sleep(4000);
  let ids = await discoverQueryIds(tabId);
  if (!ids.conversations || !ids.messages) ({ tabId, ids } = await freshQueryIds(false));
  if (!ids.conversations) {
    note(job, "Message history was not read: LinkedIn messaging did not load in the background tab. Open linkedin.com/messaging once in this browser, then sync again.");
    return false;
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
    return false;
  }
  await readThreads(job, sinceMs, (urn) => graphql(tabId, messagesUrl(ids.messages, urn)));
  return true;
}

async function runJob(): Promise<void> {
  const job = await loadJob();
  if (running || !job || job.state !== "running") return;
  running = true;
  try {
    const tabId = await linkedinTab(FEED_URL);
    if (job.phase === "starting" || job.phase === "profile") {
      job.phase = "profile";
      job.owner = parseMe(await pageFetch(tabId, `${VOYAGER}/me`));
      if (!job.owner.slug && !job.owner.memberId) throw new Error("Could not read your own LinkedIn profile");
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
    try {
      await save(job);
      await closeTabs("sync");
      await chrome.alarms.clear(ALARM);
    } finally {
      running = false;
    }
  }
}

function sameSince(a: SyncSince, b: SyncSince): boolean {
  return a.newestConnectionAt === b.newestConnectionAt && a.newestMessageAt === b.newestMessageAt && a.companies?.all === b.companies?.all;
}

function resumable(previous: JobStatus | null, since: SyncSince, options: SyncOptions): previous is JobStatus {
  if (!previous || previous.state === "done" || !sameSince(previous.since, since)) return false;
  if (options.photos && !previous.options.photos) return false;
  if (previous.state === "running") return true;
  return Date.now() - Date.parse(previous.updatedAt) < resumeWindowMs(since);
}

function start(since: SyncSince, options: SyncOptions): Promise<JobStatus> {
  const job = starting.then(() => begin(since, options));
  starting = job.catch(() => undefined);
  return job;
}

async function begin(since: SyncSince, options: SyncOptions): Promise<JobStatus> {
  const previous = await loadJob();
  const resume = resumable(previous, since, options);
  if (running) {
    if (!resume) throw new Error("A sync is already running");
    cancelRequested = false;
    return previous;
  }
  cancelRequested = false;
  let job: JobStatus;
  if (resume) {
    job = { ...previous, state: "running", error: "", options };
  } else {
    await clearCollected();
    await chrome.storage.local.remove("conversations");
    job = newJob(since, options);
  }
  await save(job);
  await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  void runJob();
  return job;
}

async function clearAfterCollect(): Promise<void> {
  const job = await loadJob();
  if (running || job?.state === "running") return;
  if (job?.state === "done" && !job.collected) {
    if (job.messagesFrom) await chrome.storage.local.set({ messagesFrom: job.messagesFrom });
    await keepUnread(job);
    await saveJob({ ...job, collected: true });
  }
  await clearCollected();
  await chrome.storage.local.remove("conversations");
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
        await closeTabs("sync");
        await chrome.alarms.clear(ALARM);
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
      await clearAfterCollect();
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
  if (sender.frameId || !sender.origin || !__TOOL_ORIGINS__.includes(sender.origin) || !fromTool(sender.url)) {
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
    if (sender.frameId || !sender.tab || !fromTool(sender.url)) {
      sendResponse({ ok: false, error: "This page is not allowed to use the extension" } satisfies ErrorResponse);
      return false;
    }
    return respond(message.request, sendResponse);
  }
  if (message.type !== "status" && message.type !== "cancel" && message.type !== "posts-status" && message.type !== "posts-cancel") return false;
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

async function resumeJobs(): Promise<void> {
  const wake = (name: string): Promise<void> => chrome.alarms.create(name, { periodInMinutes: 0.5 });
  if ((await loadJob())?.state === "running") await wake(ALARM);
  if ((await loadPostsJob())?.state === "running") await wake(POSTS_ALARM);
  if ((await outboxStatus()).job?.state === "running") await wake(OUTBOX_ALARM);
  await runJob();
}

chrome.runtime.onStartup.addListener(() => void resumeJobs());
chrome.runtime.onInstalled.addListener(() => void resumeJobs());
