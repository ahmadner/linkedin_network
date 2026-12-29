import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobStatus } from "../extension/src/protocol";
import { emptyDataset, type SyncPayload } from "../src/core/dataset";
import { buildConversations, type Conversation } from "../src/core/inbox";
import { conversationMatches, searchTerms } from "../src/core/search";
import type { Contact, Party, RawConnection, StoredMessage } from "../src/core/types";
import type { Ctx } from "../src/ui/context";

process.env.TZ = "Asia/Amman";

const bridge = vi.hoisted(() => ({
  detectExtension: vi.fn(),
  startSync: vi.fn(),
  syncStatus: vi.fn(),
  collectResult: vi.fn(),
  clearExtensionData: vi.fn(async () => undefined),
  cancelSync: vi.fn(async () => undefined),
}));
vi.mock("../src/linkedin/bridge", async (original) => ({ ...(await original<object>()), ...bridge }));

const ME: Party = { name: "Me", slug: "me" };
const ACOAA = "acoaab1234567890abcd";

function message(id: string, conversationId: string, from: Party, content: string): StoredMessage {
  return { id, conversationId, at: `2026-12-0${id}T10:00:00Z`, outgoing: false, from, to: [ME], content, origin: "linkedin" };
}

function connection(slug: string, firstName: string): RawConnection {
  return { firstName, lastName: "Ali", profileUrl: `https://www.linkedin.com/in/${slug}`, email: "", company: "", position: "", connectedOn: "2026-12-01", origin: "linkedin", sourceRow: 0, issues: [] };
}

function job(patch: Partial<JobStatus> = {}): JobStatus {
  return {
    id: "j1", state: "running", phase: "connections", startedAt: "2026-12-20T10:00:00.000Z", updatedAt: "", finishedAt: "",
    since: { newestConnectionAt: "", newestMessageAt: "" }, options: { messages: true, photos: false, maxConversations: 3000, quick: false },
    owner: { ...ME, memberId: "x" }, counts: { connections: 1, conversations: 0, messages: 0 },
    cursor: { connectionsStart: 0, conversationsBefore: 0, conversationIndex: 0 }, notes: [], error: "", ...patch,
  };
}

function payload(slugs: string[]): SyncPayload {
  return {
    collectedAt: "2026-12-20T10:05:00.000Z", owner: ME, messages: [], notes: [],
    connections: slugs.map((slug) => ({ firstName: "Omar", lastName: "Ali", slug, headline: "", connectedAt: "2026-12-19", photo: "", companies: null })),
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("document", { activeElement: null, addEventListener: () => undefined, removeEventListener: () => undefined, querySelector: () => null, getElementById: () => null });
  vi.stubGlobal("HTMLElement", class {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("local time", () => {
  it("shows stored UTC times in the time zone of the user", async () => {
    const { localDay, localStamp, localTime } = await import("../src/core/dates");
    expect(localStamp("2026-12-20T22:30:00.000Z")).toBe("2026-12-21 01:30");
    expect(localTime("2026-12-20T22:30:00Z")).toBe("01:30");
    expect(localDay("2026-12-20")).toBe("2026-12-20");
    expect(localStamp("")).toBe("");
  });
});

describe("contacts list", () => {
  it("keeps people without a company or a contact date at the end in both directions", async () => {
    const { sortContacts } = await import("../src/ui/views/contacts");
    const list = [["", null], ["Zain", 3], ["Aramex", 9]].map(([companyClean, daysSinceContact], idx) => ({ companyClean, daysSinceContact, idx }) as Contact);
    const names = (desc: boolean): string[] => sortContacts(list, "companyClean", desc).map((c) => c.companyClean);
    expect(names(false)).toEqual(["Aramex", "Zain", ""]);
    expect(names(true)).toEqual(["Zain", "Aramex", ""]);
    expect(sortContacts(list, "daysSinceContact", true).map((c) => c.daysSinceContact)).toEqual([9, 3, null]);
  });

  it("splits tags on the Arabic comma too", async () => {
    const { splitTags } = await import("../src/ui/views/contacts");
    expect(splitTags("مهم، شغل, vip ،")).toEqual(["مهم", "شغل", "vip"]);
  });
});

describe("messages page", () => {
  it("finds names whatever the hamza, and still finds plain text", async () => {
    const found = (conv: Conversation, query: string): boolean => conversationMatches(conv, searchTerms(query));
    const [conv] = buildConversations([message("1", "a", { name: "أحمد حدّاد", slug: "" }, "Hello THERE")]);
    expect(found(conv!, "احمد حداد")).toBe(true);
    expect(found(conv!, "hello there")).toBe(true);
    expect(found(conv!, "سارة")).toBe(false);
    expect(found(conv!, "🎉")).toBe(false);
  });

  it("does not link a stranger's conversation to a contact with the same name", async () => {
    const { contactFinder } = await import("../src/ui/views/messages");
    const known = message("1", "a", { name: "Omar Ali", slug: "omar-ali" }, "hi");
    const stranger = message("2", "b", { name: "Omar Ali", slug: "omar-ali-99" }, "job?");
    const dataset = { ...emptyDataset(), connections: [connection("omar-ali", "Omar")], messages: [known, stranger] };
    const find = contactFinder([{ id: "slug:omar-ali", slug: "omar-ali", fullName: "Omar Ali" } as Contact], dataset);
    const byText = (text: string) => buildConversations(dataset.messages).find((c) => c.last.content === text)!;
    expect(find(byText("hi"))?.id).toBe("slug:omar-ali");
    expect(find(byText("job?"))).toBeNull();
  });

  it("links a conversation without a profile link by name", async () => {
    const { contactFinder } = await import("../src/ui/views/messages");
    const dataset = { ...emptyDataset(), connections: [connection(ACOAA, "Omar")], messages: [message("1", "a", { name: "Omar Ali", slug: "" }, "hi")] };
    const find = contactFinder([{ id: "name:omarali|", slug: "", fullName: "Omar Ali" } as Contact], dataset);
    expect(find(buildConversations(dataset.messages)[0]!)?.id).toBe("name:omarali|");
  });
});

describe("LinkedIn sync in the page", () => {
  async function setup() {
    vi.useFakeTimers();
    const [sync, { Store }] = await Promise.all([import("../src/ui/linkedinSync"), import("../src/ui/store")]);
    const toasts: string[] = [];
    const store = new Store();
    const ctx = { store, toast: (t: string) => void toasts.push(t), go: () => undefined, busy: async (_: string, task: (p: () => void) => Promise<unknown>) => task(() => undefined) } as unknown as Ctx;
    const rerender = vi.fn();
    bridge.startSync.mockResolvedValue(job());
    const start = () => sync.runSync(ctx, rerender, { messages: true, photos: false, maxConversations: 3000 });
    return { sync, store, ctx, toasts, rerender, start };
  }

  it("does not repaint the page while the sync is running", async () => {
    const { rerender, start } = await setup();
    bridge.syncStatus.mockResolvedValue(job());
    await start();
    await vi.advanceTimersByTimeAsync(100);
    rerender.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(bridge.syncStatus).toHaveBeenCalledTimes(5);
    expect(rerender).not.toHaveBeenCalled();
  });

  it("survives one failed status check, and recovers after several", async () => {
    const { sync, toasts, start } = await setup();
    bridge.syncStatus.mockRejectedValueOnce(new Error("port closed")).mockResolvedValue(job());
    await start();
    await vi.advanceTimersByTimeAsync(4100);
    expect(toasts).toEqual([]);
    expect(sync.syncBusy()).toBe(true);
    bridge.syncStatus.mockRejectedValue(new Error("port closed"));
    bridge.detectExtension.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(toasts).toHaveLength(1);
    expect(sync.syncBusy()).toBe(false);
    expect(sync.linkedinSync.state).toBe("missing");
  });

  it("starts once on a double click", async () => {
    const { start } = await setup();
    bridge.syncStatus.mockResolvedValue(job());
    await Promise.all([start(), start()]);
    expect(bridge.startSync).toHaveBeenCalledTimes(1);
  });

  it("counts a known person with an opaque id as updated, not new", async () => {
    const { store, toasts, start } = await setup();
    store.state.dataset = { ...emptyDataset(), connections: [connection(ACOAA, "Omar")] };
    bridge.syncStatus.mockResolvedValue(job({ state: "done", finishedAt: "2026-12-20T10:05:00.000Z" }));
    bridge.collectResult.mockResolvedValue(payload([ACOAA, "new-person"]));
    await start();
    await vi.advanceTimersByTimeAsync(2100);
    expect(toasts[0]).toContain("1 شخص جديد، 1 تحدّثت");
  });

  it("drops a partial result when older data was loaded during the sync", async () => {
    const { store, toasts, start } = await setup();
    const since = { newestConnectionAt: "2026-12-10", newestMessageAt: "" };
    store.state.dataset = { ...emptyDataset(), sync: { ...emptyDataset().sync, newestConnectionAt: "2026-06-01" } };
    bridge.syncStatus.mockResolvedValue(job({ since, state: "done", finishedAt: "2026-12-20T10:05:00.000Z" }));
    bridge.collectResult.mockResolvedValue(payload(["new-person"]));
    await start();
    await vi.advanceTimersByTimeAsync(2100);
    expect(store.state.dataset.sync.newestConnectionAt).toBe("2026-06-01");
    expect(store.state.dataset.connections).toHaveLength(0);
    expect(bridge.clearExtensionData).toHaveBeenCalled();
    expect(toasts).toHaveLength(1);
  });

  it("ignores a finished job whose data was already taken", async () => {
    const { sync, store, ctx, toasts, rerender } = await setup();
    bridge.detectExtension.mockResolvedValue({ ok: true, version: "2.3.0", job: job({ state: "done", finishedAt: "2026-12-20T10:05:00.000Z" }) });
    bridge.collectResult.mockResolvedValue(payload([]));
    await sync.detectSync(ctx, rerender);
    await vi.advanceTimersByTimeAsync(100);
    expect(store.state.dataset.sync.lastSyncAt).toBe("");
    expect(toasts).toEqual([]);
  });
});
