import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, stringify } from "yaml";
import { emptyDataset, mergeExport, mergeSync, type SyncConnection } from "../src/core/dataset";
import { analyze } from "../src/core/pipeline";
import type { StatePart } from "../src/io/db";
import { decodeBytes, tableFrom, toCsv } from "../src/io/csv";
import { readTrackingWorkbook, trackingTemplateWorkbook } from "../src/io/excel";
import { importExport } from "../src/io/exportImport";
import { parseLogCsv } from "../src/io/imports";
import { emptyState, exportStateZip, importStateZip, reviveState, type AppState } from "../src/io/state";
import { Store } from "../src/ui/store";
import { sampleFiles } from "./helpers";

const db = vi.hoisted(() => ({ parts: {} as Record<string, unknown>, failLoad: false, failSave: false, writes: [] as string[][] }));

vi.mock("../src/io/db", () => {
  const load = async (): Promise<Record<string, unknown>> => {
    if (db.failLoad) throw new Error("UnknownError");
    return structuredClone(db.parts);
  };
  return {
    STATE_PARTS: ["profile", "overrides", "dataset", "tracking", "log", "inbox", "opportunities", "ai", "content"],
    loadStoredState: async () => (Object.keys(await load()).length > 0 ? load() : undefined),
    loadStoredParts: async (parts: StatePart[]) => Object.fromEntries(Object.entries(await load()).filter(([k]) => parts.includes(k as StatePart))),
    saveStoredParts: async (parts: Partial<AppState>) => {
      if (db.failSave) throw new DOMException("full", "QuotaExceededError");
      db.writes.push(Object.keys(parts));
      Object.assign(db.parts, structuredClone(parts));
    },
  };
});

const person = (slug: string, firstName: string, headline = ""): SyncConnection => ({ slug, firstName, lastName: "Test", headline, connectedAt: "2026-01-02", photo: "", companies: null });

function synced(connections: SyncConnection[], messages: Parameters<typeof mergeSync>[1]["messages"] = []): AppState {
  const state = emptyState();
  state.dataset = mergeSync(emptyDataset(), { collectedAt: "2026-02-02T00:00:00Z", owner: { name: "Me", slug: "me" }, connections, messages, notes: [] });
  return state;
}

const contactsOf = (s: AppState) => analyze({ dataset: s.dataset, profile: s.profile, overrides: s.overrides, tracking: s.tracking, log: s.log, aiMessages: {}, aiClassifications: {}, today: "2026-02-02" }).contacts;

describe("saved state file", () => {
  const longChat = () => synced([person("bob", "Bob")], Array.from({ length: 200 }, (_, i) => ({
    id: `m${i}`, conversationId: "c1", at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
    from: i % 10 === 0 ? { name: "Bob Test", slug: "bob" } : { name: "Me", slug: "me" }, to: i % 10 === 0 ? [{ name: "Me", slug: "me" }] : [], content: `hi ${i}`,
  })));

  it("loads back after a sync with a long conversation", () => {
    const state = longChat();
    const restored = importStateZip(exportStateZip(state));
    expect(restored.dataset.messages).toEqual(state.dataset.messages);
  });

  it("still opens files that were saved with shared yaml references", () => {
    const state = longChat();
    const files = unzipSync(exportStateZip(state));
    const shared = stringify(state.dataset.messages);
    expect(shared).toContain("*a1");
    expect(strFromU8(files["messages.yaml"]!)).not.toContain("*a1");
    const restored = importStateZip(zipSync({ ...files, "messages.yaml": strToU8(shared) }));
    expect(restored.dataset.messages).toEqual(state.dataset.messages);
    expect(parse(strFromU8(files["messages.yaml"]!))).toHaveLength(200);
  });

  it("keeps long Arabic profile links, their messages and tracking", () => {
    const slug = `${encodeURIComponent("عبدالرحمن-محمد-عبدالله-الشمري-الهاشمي-القحطاني-الخزرجي-الأنصاري-النعيمي").toLowerCase()}-a1`;
    const state = synced([person(slug, "عبدالرحمن")], [{ id: "m1", conversationId: "c", at: "2026-01-03T10:00:00.000Z", from: { name: "عبدالرحمن Test", slug }, to: [{ name: "Me", slug: "me" }], content: "مرحبا" }]);
    const id = contactsOf(state)[0]!.id;
    state.tracking[id] = { status: "Replied", dateSent: "", replied: "", nextStep: "", notes: "مهم", tags: [] };
    const revived = reviveState(structuredClone(state))!;
    expect(revived).toEqual(state);
    expect(contactsOf(revived)[0]!.tracking.notes).toBe("مهم");
  });
});

describe("damaged files", () => {
  it("explains which part of a save file is damaged", () => {
    const files = unzipSync(exportStateZip(emptyState()));
    const broken = zipSync({ ...files, "messages.yaml": strToU8("- id: [unclosed") });
    expect(() => importStateZip(broken)).toThrow(/damaged \(messages\.yaml/);
  });
});

describe("merging", () => {
  const connectionsOnly = () => importExport(sampleFiles().filter((f) => f.name === "Connections.csv"), "people");

  it("keeps earlier messages and invitations listed after a connections-only upload", async () => {
    const full = mergeExport(emptyDataset(), await importExport(sampleFiles(), "all"));
    const merged = mergeExport(full, await connectionsOnly());
    expect(merged.messages).toEqual(full.messages);
    expect(merged.invitations).toEqual(full.invitations);
    expect(merged.importMeta.filesFound).toEqual(expect.arrayContaining(["messages.csv", "Invitations.csv"]));
    expect(merged.importMeta.filesMissing).not.toContain("messages.csv");
    expect(merged.importMeta.warnings).toEqual([]);
  });

  it("still reports missing files when nothing was kept", async () => {
    const merged = mergeExport(emptyDataset(), await connectionsOnly());
    expect(merged.importMeta.filesMissing).toContain("messages.csv");
    expect(merged.importMeta.warnings).toHaveLength(1);
  });

  it("keeps a known connection date when a sync has none", () => {
    const state = synced([person("bob", "Bob")]);
    const next = mergeSync(state.dataset, { collectedAt: "2026-02-03T00:00:00Z", owner: { name: "Me", slug: "me" }, connections: [{ ...person("bob", "Bob"), connectedAt: "" }], messages: [], notes: [] });
    expect(next.connections[0]!.connectedOn).toBe("2026-01-02");
  });
});

describe("csv", () => {
  it("keeps Arabic readable when one byte is broken", () => {
    const text = new TextEncoder().encode("مرحبا كيفك");
    expect(decodeBytes(new Uint8Array([...text, 0xff, ...text]))).toBe("مرحبا كيفك\ufffdمرحبا كيفك");
    expect(decodeBytes(new Uint8Array([0xe3, 0xd1, 0xcd, 0xc8, 0xc7]))).toBe("مرحبا");
  });

  it("exports negative numbers as numbers", () => {
    expect(toCsv(["a", "b"], [[-5, "-5"]])).toContain("-5,'-5");
  });

  it("reads files that Excel saved with semicolons or tabs", () => {
    for (const d of [";", "\t"]) {
      const result = parseLogCsv(`full_name${d}profile_url${d}direction${d}sent_at\nSara${d}${d}received${d}20/11/2026`);
      expect(result.error).toBe("");
      expect(result.items[0]).toMatchObject({ fullName: "Sara", outgoing: false, sentAt: "2026-11-20" });
    }
    expect(tableFrom("a;b,c\n1,2", (c) => c.includes("c"))!.header).toEqual(["a;b", "c"]);
  });

  it("reads messages.csv when the browser renamed the download", async () => {
    const files = sampleFiles().map((f) => ({ ...f, name: f.name.replace(".csv", " (1).csv") }));
    const imported = await importExport(files, "x");
    expect(imported.messages).toHaveLength(8);
    expect(imported.invitations).toHaveLength(3);
  });
});

describe("tracking workbook", () => {
  it("reads back contacts whose link is a LinkedIn member id", async () => {
    const contacts = contactsOf(synced([person("acoaab1234567890abc", "Ali", "Engineer at Foo"), person("bob", "Bob")]));
    for (const c of contacts) c.tracking = { ...c.tracking, notes: `note ${c.firstName}`, tags: ["a"] };
    const result = await readTrackingWorkbook(await trackingTemplateWorkbook(contacts), new Map(contacts.map((c) => [c.profileUrl, c.id])));
    expect(result.issues).toEqual([]);
    expect([...result.items].map(([id, v]) => [id, v.notes]).sort()).toEqual(contacts.map((c) => [c.id, `note ${c.firstName}`]).sort());
  });
});

describe("store", () => {
  class FakeElement {}
  const handlers = new Map<string, () => void>();
  const page = { visibilityState: "visible", activeElement: null, addEventListener: (type: string, fn: () => void) => void handlers.set(type, fn) };
  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(700);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 60));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    Object.assign(db, { parts: {}, failLoad: false, failSave: false, writes: [] });
    handlers.clear();
    vi.stubGlobal("document", page);
    vi.stubGlobal("window", page);
    vi.stubGlobal("HTMLElement", FakeElement);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("never writes over saved data that could not be read", async () => {
    db.parts = structuredClone({ ...synced([person("bob", "Bob")]) });
    const before = structuredClone(db.parts);
    db.failLoad = true;
    const store = await Store.open();
    db.failLoad = false;
    expect(store.loadError).not.toBe("");
    store.update((s) => (s.profile.me.full_name = "x"));
    await settle();
    await store.flush();
    expect(db.parts).toEqual(before);
    store.replace(synced([person("new", "New")]));
    await settle();
    expect(store.loadError).toBe("");
    expect(db.writes).toHaveLength(1);
  });

  it("treats an incomplete save as unreadable", async () => {
    db.parts = { tracking: { "slug:bob": { notes: "x" } } };
    const store = await Store.open();
    expect(store.loadError).not.toBe("");
  });

  it("saves at once when the page is hidden", async () => {
    const store = await Store.open();
    store.update((s) => (s.profile.me.full_name = "Ahmad"));
    page.visibilityState = "hidden";
    handlers.get("visibilitychange")!();
    page.visibilityState = "visible";
    await Promise.resolve();
    expect((db.parts.profile as AppState["profile"]).me.full_name).toBe("Ahmad");
  });

  it("reports a failed save and retries it later", async () => {
    const store = await Store.open();
    const shown: string[] = [];
    store.onSaveError = (text) => shown.push(text);
    db.failSave = true;
    store.update((s) => (s.profile.me.full_name = "Ahmad"));
    await settle();
    expect(shown).toHaveLength(1);
    expect(await store.flush()).toBe(false);
    db.failSave = false;
    expect(await store.flush()).toBe(true);
    expect(store.saveError).toBe("");
    expect(db.parts.profile).toBeDefined();
  });

  it("keeps edits made in two open tabs", async () => {
    db.parts = structuredClone({ ...synced([person("bob", "Bob")]) });
    const a = await Store.open();
    const b = await Store.open();
    a.update((s) => (s.tracking["slug:bob"] = { status: "Replied", dateSent: "", replied: "", nextStep: "", notes: "from a", tags: [] }));
    await settle();
    expect(db.writes).toEqual([["tracking"]]);
    expect(b.state.tracking["slug:bob"]!.notes).toBe("from a");
    expect(b.analysis.contacts[0]!.tracking.notes).toBe("from a");
    b.update((s) => (s.dataset = mergeSync(s.dataset, { collectedAt: "2026-02-03T00:00:00Z", owner: { name: "Me", slug: "me" }, connections: [person("sara", "Sara")], messages: [], notes: [] })));
    a.update((s) => (s.tracking["slug:bob"]!.notes = "edited"));
    await settle();
    for (const store of [a, b]) {
      expect(store.state.dataset.connections).toHaveLength(2);
      expect(store.state.tracking["slug:bob"]!.notes).toBe("edited");
    }
    const reopened = await Store.open();
    expect(reopened.state).toEqual(a.state);
  });

  it("fills an empty tab when another tab saves the first data", async () => {
    const a = await Store.open();
    const b = await Store.open();
    a.replace(synced([person("bob", "Bob")]));
    await settle();
    expect(b.state.dataset.connections).toHaveLength(1);
    b.update((s) => (s.profile.me.full_name = "Ahmad"));
    await settle();
    expect(db.writes.at(-1)).toEqual(["profile"]);
    const reopened = await Store.open();
    expect(reopened.loadError).toBe("");
    expect(reopened.state.dataset.connections).toHaveLength(1);
  });

  it("recomputes the analysis when the day changes", async () => {
    vi.setSystemTime(new Date(2026, 1, 1, 12));
    const store = new Store(synced([person("bob", "Bob")], [{ id: "m", conversationId: "c", at: "2026-01-30T10:00:00Z", from: { name: "Bob Test", slug: "bob" }, to: [{ name: "Me", slug: "me" }], content: "hi" }]));
    expect(store.analysis.contacts[0]!.daysSinceContact).toBe(2);
    vi.setSystemTime(new Date(2026, 1, 3, 12));
    expect(store.analysis.contacts[0]!.daysSinceContact).toBe(4);
  });
});
