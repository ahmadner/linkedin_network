import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutboxDraft, OutboxItem, OutboxJob } from "../extension/src/protocol";
import { sentTracking } from "../src/core/outreach";
import { unsentDrafts } from "../src/core/sendQueue";
import { newTracking } from "../src/core/pipeline";

const ME = "ACoAAME0000000000000";
const LINA = "ACoAALINA00000000000";
const START = Date.parse("2026-11-20T10:00:00Z");
const MINUTE = 60_000;

const storage = new Map<string, unknown>();
const posts: string[] = [];
const lookups: string[] = [];
let onPost: () => unknown = () => ({ status: 200, url: "https://www.linkedin.com/voyager", body: {} });

const profile = (id: string, slug: string) => ({ entityUrn: `urn:li:fsd_profile:${id}`, publicIdentifier: slug, firstName: "X" });
let lookup: (slug: string) => unknown = (slug) => ({ included: [profile(`ACoAA${slug.padEnd(15, "0")}`, slug)] });

async function executeScript({ args }: { args: [string, string, string | null] }) {
  const [url, method, body] = args;
  const ok = (value: unknown) => [{ result: { status: 200, url, body: value } }];
  if (method === "POST") {
    posts.push(body ?? "");
    return [{ result: await onPost() }];
  }
  if (url.endsWith("/me")) return ok({ included: [profile(ME, "me")] });
  const slug = decodeURIComponent(url.split("memberIdentity=")[1] ?? "");
  lookups.push(slug);
  return ok(lookup(slug));
}

const job = (): OutboxJob => storage.get("outbox") as OutboxJob;
const draft = (key: string, slug = key): OutboxDraft => ({ key, kind: "message", slug, memberId: "", name: key, text: `hi ${key}` });
const load = () => import("../extension/src/outbox");
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: START });
  storage.clear();
  posts.length = 0;
  lookups.length = 0;
  onPost = () => ({ status: 200, url: "https://www.linkedin.com/voyager", body: {} });
  lookup = (slug) => ({ included: [profile(`ACoAA${slug.padEnd(15, "0")}`, slug)] });
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (key: string) => (storage.has(key) ? { [key]: structuredClone(storage.get(key)) } : {}),
        set: async (values: Record<string, unknown>) => Object.entries(values).forEach(([k, v]) => storage.set(k, structuredClone(v))),
        remove: async (key: string) => void storage.delete(key),
      },
      session: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
    },
    permissions: { contains: async () => true },
    alarms: { create: async () => undefined, clear: async () => true },
    tabs: { query: async () => [{ id: 1, status: "complete", url: "https://www.linkedin.com/feed/" }], remove: async () => undefined },
    scripting: { executeScript },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("send list in the extension", () => {
  it("sends one message when several wake-ups arrive together", async () => {
    const { processOutbox, startOutbox } = await load();
    await startOutbox("message", [draft("lina"), draft("omar")]);
    await Promise.all([processOutbox(), processOutbox(), processOutbox()]);
    await flush();
    expect(posts).toHaveLength(1);
    expect(job().items.map((i) => i.state)).toEqual(["sent", "pending"]);
  });

  it("refuses the same text to the same person within a week, but sends a new one", async () => {
    const { startOutbox } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    vi.setSystemTime(START + 10 * MINUTE);
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(posts).toHaveLength(1);
    expect(job().items[0]).toMatchObject({ state: "failed", error: "Already sent to this person." });
    vi.setSystemTime(START + 20 * MINUTE);
    await startOutbox("message", [{ ...draft("lina"), text: "a different text" }]);
    await flush();
    expect(posts).toHaveLength(2);
  });

  it("treats a server error on the send as unconfirmed", async () => {
    onPost = () => ({ status: 502, url: "", body: null });
    const { startOutbox, usage } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(job().items[0]).toMatchObject({ state: "failed", error: expect.stringContaining("did not confirm") });
    expect((await usage()).message.day).toBe(1);
  });

  it("stops the list without saying signed out when LinkedIn refuses the send", async () => {
    onPost = () => ({ status: 403, url: "", body: null });
    const { startOutbox } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(job()).toMatchObject({ state: "stopped", error: expect.stringContaining("refused this send"), items: [{ state: "pending" }] });
  });

  it("accepts one of two lists started at the same moment", async () => {
    const { startOutbox } = await load();
    const results = await Promise.allSettled([startOutbox("message", [draft("lina")]), startOutbox("message", [draft("lina")])]);
    await flush();
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
    expect(posts).toHaveLength(1);
  });

  it("never repeats a send that was cut off before its result was saved", async () => {
    onPost = () => new Promise(() => undefined);
    await (await load()).startOutbox("message", [draft("lina"), draft("omar")]);
    await flush();
    expect(posts).toHaveLength(1);
    vi.resetModules();
    onPost = () => ({ status: 200, url: "", body: {} });
    const { processOutbox } = await load();
    await processOutbox();
    expect(posts).toHaveLength(1);
    expect(job().items[0]).toMatchObject({ state: "failed", error: expect.stringContaining("did not confirm") });
    vi.setSystemTime(START + 3 * MINUTE);
    await processOutbox();
    expect(posts).toHaveLength(2);
    expect(job()).toMatchObject({ state: "done", items: [{ state: "failed" }, { state: "sent" }] });
  });

  it("says a send is unconfirmed when the tab gives no answer, and counts it", async () => {
    onPost = () => null;
    const { startOutbox, usage } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(job().items[0]).toMatchObject({ state: "failed", error: expect.stringContaining("did not confirm") });
    expect((await usage()).message.day).toBe(1);
  });

  it("keeps the person pending and uncounted when LinkedIn refuses with a warning", async () => {
    onPost = () => ({ status: 429, url: "", body: null });
    const { startOutbox, usage } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(job()).toMatchObject({ state: "stopped", items: [{ state: "pending" }] });
    expect(storage.has("outboxSending")).toBe(false);
    expect((await usage()).message.day).toBe(0);
  });

  it("stops at once when asked during a send", async () => {
    let answer: (value: unknown) => void = () => undefined;
    onPost = () => new Promise((resolve) => (answer = resolve));
    const { startOutbox, stopOutbox } = await load();
    await startOutbox("message", [draft("lina"), draft("omar")]);
    await flush();
    await stopOutbox();
    answer({ status: 200, url: "", body: {} });
    await flush();
    expect(job()).toMatchObject({ state: "stopped", error: "Stopped by you.", items: [{ state: "sent" }, { state: "pending" }] });
  });

  it("finishes after the last person and keeps the gap for the next list", async () => {
    const { processOutbox, startOutbox } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(job().state).toBe("done");
    await startOutbox("message", [draft("omar")]);
    await flush();
    expect(posts).toHaveLength(1);
    expect(job().nextAt).toBeGreaterThanOrEqual(START + 45_000);
    vi.setSystemTime(START + 2 * MINUTE + 1);
    await processOutbox();
    expect(posts).toHaveLength(2);
  });

  it("does not send to someone else when LinkedIn returns other people", async () => {
    lookup = () => ({ included: [profile(ME, "me"), profile("ACoAAOTHER0000000000", "other")] });
    const { startOutbox } = await load();
    await startOutbox("message", [draft("lina")]);
    await flush();
    expect(posts).toHaveLength(0);
    expect(job().items[0]).toMatchObject({ state: "failed", error: "Could not find this person on LinkedIn" });
  });

  it("does not send to yourself", async () => {
    lookup = () => ({ included: [profile(ME, "me")] });
    await (await load()).startOutbox("message", [draft("lina")]);
    await flush();
    expect(posts).toHaveLength(0);
  });

  it("reaches people with a long Arabic profile link", async () => {
    const name = "محمد-عبدالله-الخطيب-12345";
    const slug = encodeURIComponent(name).toLowerCase();
    expect(slug.length).toBeGreaterThan(100);
    lookup = () => ({ included: [profile("ACoAAOTHER0000000000", "other"), profile(LINA, encodeURIComponent(name))] });
    await (await load()).startOutbox("message", [draft("slug", slug)]);
    await flush();
    expect(lookups).toEqual([name]);
    expect(JSON.parse(posts[0]!).hostRecipientUrns).toEqual([`urn:li:fsd_profile:${LINA}`]);
  });
});

describe("what the site records after sending", () => {
  const at = new Date(2026, 10, 20, 0, 30).toISOString();
  const item = (patch: Partial<OutboxItem>): OutboxItem => ({ ...draft("lina"), state: "sent", error: "", at, ...patch });

  it("uses the local day and never undoes later progress", () => {
    expect(sentTracking(undefined, at)).toMatchObject({ status: "Message sent", dateSent: "2026-11-20" });
    expect(sentTracking({ ...newTracking(), status: "Replied", dateSent: "2026-11-20" }, at)).toBeNull();
    expect(sentTracking({ ...newTracking(), status: "Meeting booked", dateSent: "2026-10-01", notes: "n" }, at)).toMatchObject({ status: "Meeting booked", dateSent: "2026-11-20", notes: "n" });
  });

  it("removes only the drafts that were really sent", () => {
    const drafts = [{ key: "lina", text: "hi lina " }, { key: "omar", text: "hi omar" }];
    expect(unsentDrafts(drafts, [item({}), item({ key: "omar", text: "hi omar", state: "failed" })]).map((d) => d.key)).toEqual(["omar"]);
    expect(unsentDrafts([{ key: "lina", text: "a new follow-up" }], [item({})])).toHaveLength(1);
  });
});

describe("signed add-on info", () => {
  it("remembers the commit of the signed add-on when a later build reuses it", () => {
    const dir = mkdtempSync(join(tmpdir(), "ext-info-"));
    const live = join(dir, "live.json");
    const next = join(dir, "next.json");
    const run = (...args: string[]) => execFileSync("node", ["scripts/extension-info.mjs", ...args], { encoding: "utf8" }).trim();
    const commit = "a".repeat(40);
    writeFileSync(live, JSON.stringify({ version: "1.7.0", firefox: { version: "1.7.0.5", signed: false } }));
    writeFileSync(next, JSON.stringify({ version: "1.7.0", firefox: { version: "1.7.0", signed: false } }));
    expect(run(live, "signed-commit")).toBe("");
    run(live, "signed", commit);
    run(next, "copy-firefox", live);
    expect(run(next, "signed-commit")).toBe(commit);
    expect(JSON.parse(readFileSync(next, "utf8")).firefox).toEqual({ version: "1.7.0.5", signed: true, commit });
  });
});

describe("extension connection", () => {
  it("turns a browser connection failure into the known message", async () => {
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: { message: "Could not establish connection. Receiving end does not exist." },
        sendMessage: (_id: string, _message: unknown, callback: (r: unknown) => void) => callback(undefined),
      },
    });
    const { outboxStatus } = await import("../src/linkedin/bridge");
    await expect(outboxStatus()).rejects.toThrow("The extension did not answer.");
  });

  it("reads posts once when several wake-ups arrive together", async () => {
    const postsJob = { state: "running", owner: { memberId: "" }, notes: [], counts: { posts: 0, pages: 0 } };
    const profileReads = vi.fn(async () => ({ memberId: "" }));
    vi.doMock("../extension/src/store", () => ({ loadPostsJob: async () => structuredClone(postsJob), savePostsJob: async () => undefined, clearPosts: async () => undefined, putPosts: async () => undefined, count: async () => 0 }));
    vi.doMock("../extension/src/tab", () => ({ linkedinTab: profileReads, pageRequest: async () => ({}), closeTabs: async () => undefined, isFatal: () => false, StopError: class extends Error {}, FEED_URL: "" }));
    const { runPostsJob } = await import("../extension/src/postsSync");
    await Promise.all([runPostsJob(), runPostsJob()]);
    vi.doUnmock("../extension/src/store");
    vi.doUnmock("../extension/src/tab");
    expect(profileReads).toHaveBeenCalledTimes(1);
  });
});
