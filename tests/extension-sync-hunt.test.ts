import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findGraphqlUrls, slugFromUrl } from "../extension/src/linkedin";
import { nextUnread, resumeWindowMs, withUnread } from "../extension/src/options";
import type { CollectedConnection, CollectedMessage, JobStatus, SyncOptions, SyncSince } from "../extension/src/protocol";

const db = vi.hoisted(() => ({ connections: new Map<string, unknown>(), messages: new Map<string, unknown>(), job: null as unknown }));

vi.mock("../extension/src/store", () => ({
  putConnections: async (items: CollectedConnection[]) => items.forEach((c) => db.connections.set(c.slug, c)),
  putMessages: async (items: CollectedMessage[]) => items.forEach((m) => db.messages.set(m.id, m)),
  knownSlugs: async () => new Map([...db.connections.values()].map((c) => [(c as CollectedConnection).memberId, (c as CollectedConnection).slug])),
  allConnections: async () => [...db.connections.values()],
  count: async (part: "connections" | "messages") => db[part].size,
  page: async (part: "connections" | "messages") => [...db[part].values()],
  clearCollected: async () => {
    db.connections.clear();
    db.messages.clear();
  },
  loadJob: async () => structuredClone(db.job),
  saveJob: async (job: unknown) => {
    db.job = structuredClone(job);
  },
  loadPostsJob: async () => null,
  savePostsJob: async () => undefined,
  putPosts: async () => undefined,
  clearPosts: async () => undefined,
}));

const NOW = Date.UTC(2026, 11, 29, 12, 0);
const HOUR = 60 * 60_000;
const ME = "ACoAAA1111111111111111";
const OPTIONS: SyncOptions = { messages: true, photos: false, maxConversations: 3000, quick: true };
const SINCE: SyncSince = { newestConnectionAt: "2026-12-29", newestMessageAt: new Date(NOW - HOUR).toISOString() };
const FIRST: SyncSince = { newestConnectionAt: "", newestMessageAt: "" };
const LIST = "messengerConversations.a1";

type Answer = { status: number; body: unknown } | "dropped" | "hang";
type Listener = (...args: never[]) => unknown;

const ok = (body: unknown): Answer => ({ status: 200, body });
const person = (i: number): object => ({ createdAt: NOW, connectedMember: { publicIdentifier: `p${i}`, firstName: "P", lastName: String(i), entityUrn: `urn:li:fsd_profile:${memberId(i)}` } });
const memberId = (i: number): string => `ACoAAB${String(i).padStart(16, "0")}`;
const conversation = (n: number, at = NOW - 1000): object => ({ entityUrn: `conv${n}`, lastActivityAt: at, conversationParticipants: [] });
const thread = (url: string): Answer => {
  const conv = /conversationUrn:(\w+)/.exec(url)![1]!;
  return ok({ data: { q: { elements: [{ entityUrn: `${conv}-m`, deliveredAt: NOW - 1000, sender: { name: "Lina" }, body: { text: "hi" } }] } } });
};
const startOf = (url: string): number => Number(/start=(\d+)/.exec(url)![1]);

let listeners: Record<string, Listener>;
let local: Record<string, unknown>;
let session: Record<string, unknown>;
let tabs: Map<number, { id: number; url: string; status: string }>;
let alarms: Set<string>;
let requests: string[];
let bundleQueries: Record<string, string>;
let respond: (url: string) => Answer | undefined;

function fallback(url: string): Answer {
  if (url.endsWith("/me")) return ok({ entityUrn: `urn:li:fs_miniProfile:${ME}`, publicIdentifier: "me", firstName: "Me", lastName: "X" });
  if (url.includes("connections?")) return ok({ elements: startOf(url) === 0 ? [person(0)] : [] });
  if (url.includes(LIST)) return ok({ data: { q: { elements: [], metadata: {} } } });
  return { status: 400, body: {} };
}

function area(read: () => Record<string, unknown>): object {
  return {
    get: async (key: string | null) => structuredClone(key === null ? read() : key in read() ? { [key]: read()[key] } : {}),
    set: async (values: Record<string, unknown>) => Object.assign(read(), structuredClone(values)),
    remove: async (keys: string | string[]) => [keys].flat().forEach((k) => delete read()[k]),
  };
}

function fakeChrome(): object {
  const event = (name: string): object => ({ addListener: (fn: Listener) => (listeners[name] = fn) });
  return {
    runtime: { id: "ext", getManifest: () => ({ version: "1" }), getPlatformInfo: async () => ({}), onMessage: event("message"), onMessageExternal: event("external"), onStartup: event("startup"), onInstalled: event("installed") },
    permissions: { contains: async () => true },
    alarms: { create: async (name: string) => void alarms.add(name), clear: async (name: string) => alarms.delete(name), onAlarm: event("alarm") },
    webRequest: { onBeforeRequest: event("webRequest") },
    storage: { local: area(() => local), session: area(() => session) },
    tabs: {
      query: async () => [...tabs.values()].filter((t) => t.url.startsWith("https://www.linkedin.com/")),
      get: async (id: number) => tabs.get(id) ?? Promise.reject(new Error(`No tab with id: ${id}.`)),
      create: async ({ url }: { url: string }) => {
        const tab = { id: 100 + tabs.size, url, status: "complete" };
        tabs.set(tab.id, tab);
        return tab;
      },
      remove: async (id: number) => void tabs.delete(id),
    },
    scripting: {
      executeScript: async ({ target, args, func }: { target: { tabId: number }; args?: [string]; func: () => unknown }) => {
        if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}.`);
        if (!args) return [{ result: String(func).includes("getEntriesByType") ? [] : bundleQueries }];
        requests.push(args[0]);
        const answer = respond(args[0]) ?? fallback(args[0]);
        if (answer === "hang") return new Promise(() => undefined);
        return [{ result: answer === "dropped" ? null : { ...answer, url: args[0] } }];
      },
    },
  };
}

async function loadWorker(): Promise<void> {
  vi.clearAllTimers();
  vi.resetModules();
  listeners = {};
  await import("../extension/src/background");
}

function ask<T = { ok: boolean; error?: string; job: JobStatus }>(request: object): Promise<T> {
  return new Promise((resolve) => {
    listeners.external!(...([request, { origin: "https://tool.test", url: "https://tool.test/" }, resolve] as never[]));
  });
}

const job = (): JobStatus => db.job as JobStatus;
const requested = (part: string): string[] => requests.filter((u) => u.includes(part));

async function settle(limitMs = 3 * HOUR): Promise<void> {
  for (let t = 0; t < limitMs && job()?.state === "running"; t += 5000) await vi.advanceTimersByTimeAsync(5000);
  await vi.advanceTimersByTimeAsync(1000);
}

async function sync(since: SyncSince, options: Partial<SyncOptions> = {}): Promise<JobStatus> {
  await ask({ type: "start", since, options: { ...OPTIONS, ...options } });
  await settle();
  return job();
}

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW });
  db.connections.clear();
  db.messages.clear();
  db.job = null;
  local = {};
  session = {};
  tabs = new Map([[1, { id: 1, url: "https://www.linkedin.com/feed/", status: "complete" }]]);
  alarms = new Set();
  requests = [];
  bundleQueries = { "find-conversations-by-category": LIST, "sync-messages": "messengerMessages.c3" };
  respond = () => undefined;
  vi.stubGlobal("chrome", fakeChrome());
  vi.stubGlobal("__TOOL_ORIGINS__", ["https://tool.test"]);
  vi.stubGlobal("__TOOL_PREFIXES__", ["https://tool.test/"]);
  await loadWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reading people", () => {
  const pages = (total: number) => (url: string): Answer | undefined => {
    if (!url.includes("Profile-16")) return undefined;
    const start = startOf(url);
    return ok({ elements: Array.from({ length: Math.max(0, Math.min(40, total - start)) }, (_, i) => person(start + i)) });
  };

  it("does not take a dropped or cut answer for the end of the list", async () => {
    let drops = 0;
    respond = (url) => (url.includes("start=40") && (drops += 1) <= 2 ? "dropped" : pages(100)(url));
    expect((await sync(FIRST, { messages: false })).state).toBe("done");
    expect(db.connections.size).toBe(100);
  });

  it("fails instead of finishing when a page has no data", async () => {
    respond = (url) => (url.includes("start=40") ? ok(null) : pages(100)(url));
    expect(await sync(FIRST, { messages: false })).toMatchObject({ state: "error", error: expect.stringContaining("without data") });
  });

  it("gives up on a request that never answers and tries again", async () => {
    let hangs = 0;
    respond = (url) => (url.includes("start=0") && (hangs += 1) === 1 ? "hang" : pages(10)(url));
    expect((await sync(FIRST, { messages: false })).state).toBe("done");
    expect(db.connections.size).toBe(10);
  });

  it("keeps going when the LinkedIn tab is closed in the middle", async () => {
    respond = (url) => {
      if (url.includes("start=40")) tabs.delete(1);
      return pages(100)(url);
    };
    expect((await sync(FIRST, { messages: false })).state).toBe("done");
    expect(db.connections.size).toBe(100);
    expect(tabs.size).toBe(0);
  });

  it("finishes when it resumes exactly at the end of the list", async () => {
    respond = (url) => (url.includes("connections?count") ? { status: 410, body: {} } : pages(40)(url));
    await ask({ type: "start", since: FIRST, options: { ...OPTIONS, messages: false } });
    await vi.advanceTimersByTimeAsync(500);
    expect(job().cursor.connectionsStart).toBe(40);
    await loadWorker();
    listeners.alarm!(...([{ name: "lnt-resume" }] as never[]));
    await settle();
    expect(job()).toMatchObject({ state: "done", error: "" });
  });

  it("does not store messages when it cannot tell who the owner is", async () => {
    respond = (url) => (url.endsWith("/me") ? ok({}) : undefined);
    expect(await sync(FIRST)).toMatchObject({ state: "error", error: expect.stringContaining("own LinkedIn profile") });
  });
});

describe("reading companies", () => {
  it("reads a failed batch again before it finishes", async () => {
    let failed = false;
    respond = (url) => {
      if (url.includes("Profile-16")) return ok({ elements: startOf(url) === 0 ? Array.from({ length: 40 }, (_, i) => person(i)) : [] });
      if (!url.includes("identity/dash/profiles")) return undefined;
      if (!failed) {
        failed = true;
        return { status: 400, body: {} };
      }
      return ok([...url.matchAll(/ACoA\w+/g)].map(([id]) => ({ entityUrn: `urn:li:fsd_profile:${id}`, publicIdentifier: id, profilePositionGroups: { elements: [{ profilePositionInPositionGroup: { elements: [{ companyName: "Acme" }] } }] } })));
    };
    const done = await sync({ ...FIRST, companies: { all: true, known: [] } }, { messages: false });
    expect(done).toMatchObject({ state: "done", companies: true, notes: [] });
    expect([...db.connections.values()].filter((c) => (c as CollectedConnection).companies?.[0] === "Acme")).toHaveLength(40);
  });
});

describe("reading messages", () => {
  const list = (conversations: object[]) => (url: string): Answer | undefined => {
    if (url.includes(LIST)) return ok({ data: { q: { elements: url.includes("PRIMARY_INBOX") ? conversations : [], metadata: {} } } });
    return url.includes("messengerMessages.c3") ? thread(url) : undefined;
  };

  it("finds the new message query when the stored one stops working, even for one conversation", async () => {
    local.messengerQueries = { conversations: LIST, messages: "messengerMessages.dead" };
    respond = list([conversation(1)]);
    expect((await sync(SINCE)).notes).toEqual([]);
    expect([...db.messages.keys()]).toEqual(["conv1-m"]);
    expect(local.messengerQueries).toEqual({ conversations: LIST, messages: "messengerMessages.c3" });
  });

  it("reads a conversation again when it fails once", async () => {
    let failed = false;
    const answers = list([1, 2, 3].map((n) => conversation(n)));
    respond = (url) => {
      if (!failed && url.includes("conversationUrn:conv2")) {
        failed = true;
        return { status: 400, body: {} };
      }
      return answers(url);
    };
    expect((await sync(SINCE)).notes).toEqual([]);
    expect([...db.messages.keys()].sort()).toEqual(["conv1-m", "conv2-m", "conv3-m"]);
  });

  it("skips one broken conversation and still finishes", async () => {
    const answers = list([1, 2, 3].map((n) => conversation(n)));
    respond = (url) => (url.includes("conversationUrn:conv2") ? { status: 400, body: {} } : answers(url));
    const done = await sync(FIRST);
    expect(done).toMatchObject({ state: "done", history: true });
    expect(done.notes).toEqual(["1 conversations could not be read in full and were skipped."]);
  });

  it("starts the next sync from the messages the last one could not read", async () => {
    respond = (url) => (url.includes("messengerMessages") ? { status: 400, body: {} } : list([conversation(1)])(url));
    const failed = await sync(SINCE);
    expect(failed.notes[0]).toContain("Message history was not read");
    await ask({ type: "clear" });
    expect(local.messagesFrom).toBe(NOW - 2 * HOUR);

    vi.setSystemTime(NOW + 5 * HOUR);
    respond = list([conversation(1)]);
    const newest = new Date(NOW + 5 * HOUR).toISOString();
    expect((await sync({ ...SINCE, newestMessageAt: newest })).notes).toEqual([]);
    expect([...db.messages.keys()]).toEqual(["conv1-m"]);
    await ask({ type: "clear" });
    expect(local.messagesFrom).toBeGreaterThan(NOW + 3 * HOUR);
  });

  it("covers messages that arrive during a long sync", async () => {
    respond = list([conversation(1)]);
    await sync(FIRST);
    await ask({ type: "clear" });
    expect(local.messagesFrom).toBe(NOW - HOUR);
    expect(withUnread(NOW + 2 * HOUR, NOW - HOUR, NOW + 3 * HOUR)).toBe(NOW - HOUR);
    expect(withUnread(0, NOW, NOW)).toBe(0);
    expect(withUnread(NOW, NOW - 100 * 24 * HOUR, NOW)).toBe(NOW - 14 * 24 * HOUR);
  });

  it("reads past the first page after the main way failed in the middle", async () => {
    const base = "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql";
    local.queryIds = { conversations: `${base}?queryId=messengerConversations.0d&variables=(mailboxUrn:x)`, messages: `${base}?queryId=messengerMessages.0d&variables=(conversationUrn:x)` };
    const page = (from: number): object[] => Array.from({ length: 20 }, (_, i) => conversation(from + i, NOW - (from + i) * 1000));
    respond = (url) => {
      if (url.includes(LIST)) return url.includes("nextCursor") ? { status: 400, body: {} } : ok({ data: { q: { elements: page(1), metadata: { nextCursor: "n" } } } });
      if (url.includes("messengerConversations.0d")) {
        const before = Number(/lastUpdatedBefore:(\d+)/.exec(url)?.[1] ?? NOW);
        return ok({ elements: page(1 + Math.floor((NOW - before) / 1000)).filter((c) => Number((c as { entityUrn: string }).entityUrn.slice(4)) <= 40) });
      }
      return url.includes("messengerMessages.0d") ? thread(url) : undefined;
    };
    const done = await sync(FIRST);
    expect(db.messages.size).toBe(40);
    expect(done.history).toBeFalsy();
  });
});

describe("running one sync at a time", () => {
  const slow = (url: string): Answer | undefined => (url.includes("Profile-16") ? ok({ elements: startOf(url) < 400 ? Array.from({ length: 40 }, (_, i) => person(startOf(url) + i)) : [] }) : undefined);

  it("does not run twice when the alarm and the browser start together", async () => {
    respond = slow;
    await ask({ type: "start", since: FIRST, options: { ...OPTIONS, messages: false } });
    await vi.advanceTimersByTimeAsync(500);
    await loadWorker();
    requests = [];
    listeners.startup!();
    listeners.alarm!(...([{ name: "lnt-resume" }] as never[]));
    await settle();
    expect(db.connections.size).toBe(400);
    expect(new Set(requested("Profile-16")).size).toBe(requested("Profile-16").length);
  });

  it("gives two pages that start together the same job", async () => {
    respond = slow;
    const request = { type: "start", since: FIRST, options: { ...OPTIONS, messages: false } };
    const [a, b] = await Promise.all([ask(request), ask(request)]);
    expect(a.job.id).toBe(b.job.id);
    await settle();
    expect(job().state).toBe("done");
  });

  it("continues after the extension is updated and closes the tab the old worker opened", async () => {
    respond = slow;
    tabs.clear();
    await ask({ type: "start", since: FIRST, options: { ...OPTIONS, messages: false } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(tabs.size).toBe(1);
    await loadWorker();
    alarms.clear();
    listeners.installed!();
    await vi.advanceTimersByTimeAsync(100);
    expect([...alarms]).toEqual(["lnt-resume"]);
    await settle();
    expect(job().state).toBe("done");
    expect(tabs.size).toBe(0);
    expect(alarms.size).toBe(0);
  });

  it("does not wipe a running sync when another page clears the last one", async () => {
    respond = slow;
    await ask({ type: "start", since: FIRST, options: { ...OPTIONS, messages: false } });
    await vi.advanceTimersByTimeAsync(500);
    await ask({ type: "clear" });
    await settle();
    expect(db.connections.size).toBe(400);
  });

  it("stops during a long wait and can start again", async () => {
    respond = (url) => (url.includes("Profile-16") ? { status: 500, body: {} } : undefined);
    const request = { type: "start", since: FIRST, options: { ...OPTIONS, messages: false } };
    await ask(request);
    await vi.advanceTimersByTimeAsync(1000);
    await ask({ type: "cancel" });
    await vi.advanceTimersByTimeAsync(6000);
    expect(job().state).toBe("cancelled");
    respond = slow;
    await ask(request);
    await settle();
    expect(job().state).toBe("done");
  });

  it("starts over when photos are asked for after a stopped sync without them", async () => {
    respond = slow;
    await ask({ type: "start", since: SINCE, options: { ...OPTIONS, messages: false } });
    await vi.advanceTimersByTimeAsync(100);
    await ask({ type: "cancel" });
    await vi.advanceTimersByTimeAsync(5000);
    const stopped = job();
    expect(stopped.state).toBe("cancelled");
    const { job: next } = await ask({ type: "start", since: SINCE, options: { ...OPTIONS, messages: false, photos: true } });
    expect(next.id).not.toBe(stopped.id);
    await settle();
    expect(db.connections.size).toBe(400);
  });
});

describe("odd LinkedIn values", () => {
  it("never keeps a filtered or later page as the inbox request", () => {
    const base = "https://www.linkedin.com/voyager/api/voyagerMessagingGraphQL/graphql?queryId=messengerConversations.a1&variables=";
    const inbox = `${base}(query:(predicateUnions:List((conversationCategoryPredicate:(category:PRIMARY_INBOX)))),count:20,mailboxUrn:x)`;
    const archived = inbox.replace("PRIMARY_INBOX", "ARCHIVED");
    const later = inbox.replace("mailboxUrn:x", "mailboxUrn:x,nextCursor:abc");
    expect(findGraphqlUrls([inbox, archived, later]).conversations).toBe(inbox);
  });

  it("does not crash on a profile link with a broken percent sign", () => {
    expect(slugFromUrl("https://www.linkedin.com/in/100%-lina")).toBe("100%-lina");
    expect(slugFromUrl("https://www.linkedin.com/in/%D8%A3%D8%AD%D9%85%D8%AF")).toBe("أحمد");
  });
});

describe("linking and finishing", () => {
  const lina = "ACoAAB0000000000000000";
  const linkedList = (url: string): Answer | undefined => {
    if (url.includes(LIST)) return ok({ data: { q: { elements: url.includes("PRIMARY_INBOX") ? [conversation(1)] : [], metadata: {} } } });
    if (!url.includes("messengerMessages.c3")) return undefined;
    return ok({ data: { q: { elements: [{ entityUrn: "m1", deliveredAt: NOW - 1000, sender: { hostIdentityUrn: `urn:li:fsd_profile:${lina}`, participantType: { member: { firstName: { text: "Other" }, profileUrl: `https://www.linkedin.com/in/${lina}` } } }, body: { text: "hi" } }] } } });
  };

  it("links a message to the person by member id", async () => {
    respond = linkedList;
    await sync(FIRST);
    expect([...db.messages.values()]).toMatchObject([{ from: { name: "Other", slug: "p0" } }]);
  });

  it("reads everyone once to learn member ids, then only new people", async () => {
    const pages = (url: string): Answer | undefined => (url.includes("Profile-16") ? ok({ elements: Array.from({ length: Math.max(0, Math.min(40, 100 - startOf(url))) }, (_, i) => ({ ...person(startOf(url) + i), createdAt: NOW - 90 * 24 * HOUR })) }) : undefined);
    respond = pages;
    await sync(SINCE, { messages: false });
    expect(requested("Profile-16").length).toBe(4);
    requests.length = 0;
    await sync({ ...SINCE, newestMessageAt: new Date(NOW).toISOString() }, { messages: false });
    expect(requested("Profile-16").length).toBe(1);
  });

  it("does not skip people when a page holds deleted accounts", async () => {
    const gone = { createdAt: NOW, connectedMember: "urn:li:fsd_profile:gone" };
    respond = (url) => {
      if (!url.includes("Profile-16")) return undefined;
      const start = startOf(url);
      return ok({ elements: start === 0 ? [person(0), gone] : start === 2 ? [gone, gone] : start === 4 ? [person(4)] : [] });
    };
    await sync(FIRST, { messages: false });
    expect([...db.connections.keys()]).toEqual(["p0", "p4"]);
  });

  it("tries a skipped conversation again in the next sync, then gives up", async () => {
    let broken = true;
    respond = (url) => {
      if (url.includes(LIST)) return ok({ data: { q: { elements: url.includes("PRIMARY_INBOX") ? [conversation(1), conversation(2)] : [], metadata: {} } } });
      if (!url.includes("messengerMessages.c3")) return undefined;
      return broken && url.includes("conv2") ? { status: 400, body: {} } : thread(url);
    };
    await sync(SINCE);
    await ask({ type: "clear" });
    expect(local.unreadThreads).toMatchObject({ threads: [{ urn: "conv2", tries: 1 }] });
    broken = false;
    const known = respond;
    respond = (url) => (url.includes(LIST) ? undefined : known(url));
    await sync({ ...SINCE, newestMessageAt: new Date(NOW + 6 * HOUR).toISOString() });
    expect([...db.messages.keys()]).toEqual(["conv2-m"]);
    await ask({ type: "clear" });
    expect(local.unreadThreads).toMatchObject({ threads: [] });
    expect(nextUnread([{ urn: "a", from: 5, tries: 4 }], ["a", "b"], 9)).toEqual([{ urn: "b", from: 9, tries: 1 }]);
  });

  it("marks a collected job so that a restored backup does not take it again", async () => {
    await sync(FIRST, { messages: false });
    await ask({ type: "clear" });
    expect(job()).toMatchObject({ state: "done", collected: true });
  });

  it("gives a full first sync days to resume and a quick one half an hour", () => {
    expect(resumeWindowMs(FIRST)).toBe(72 * HOUR);
    expect(resumeWindowMs(SINCE)).toBe(HOUR / 2);
  });

  it("refuses a page that frames the tool", async () => {
    const answer = await new Promise((resolve) => listeners.external!(...([{ type: "hello" }, { origin: "https://tool.test", url: "https://tool.test/", frameId: 3 }, resolve] as never[])));
    expect(answer).toMatchObject({ ok: false });
  });
});
