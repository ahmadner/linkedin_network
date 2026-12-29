import { describe, expect, it } from "vitest";
import { activeOverride, buildConversations, conversations, manualDirections, sanitizeInbox, statusOf } from "../src/core/inbox";
import { conversationMatches, searchTerms } from "../src/core/search";
import type { Party, StoredMessage } from "../src/core/types";

const me: Party = { name: "Me", slug: "me" };
const lina: Party = { name: "Lina Haddad", slug: "lina-haddad" };
const omar: Party = { name: "Omar Khalil", slug: "omar-khalil" };
const sara: Party = { name: "Sara Odeh", slug: "" };

const msg = (id: string, conversationId: string, at: string, outgoing: boolean, other: Party[]): StoredMessage => ({
  id, conversationId, at, outgoing, content: `text ${id}`, origin: "export",
  from: outgoing ? me : other[0]!,
  to: outgoing ? other : [me],
});

const messages: StoredMessage[] = [
  msg("3", "c1", "2026-11-03T10:00:00Z", false, [lina]),
  msg("1", "c1", "2026-11-01T10:00:00Z", true, [lina]),
  msg("2", "c1", "2026-11-02T10:00:00Z", false, [lina]),
  msg("4", "c2", "2026-11-04T10:00:00Z", false, [omar]),
  msg("5", "c2", "2026-11-05T10:00:00Z", true, [omar]),
  msg("6", "c2", "2026-11-06T10:00:00Z", true, [omar]),
  msg("7", "", "2026-11-07T10:00:00Z", false, [sara]),
];

describe("conversations", () => {
  it("groups messages by thread, newest conversation first, messages in time order", () => {
    const list = buildConversations(messages);
    expect(list.map((c) => c.items.map((i) => i.message.id))).toEqual([["7"], ["4", "5", "6"], ["1", "2", "3"]]);
    expect(list.map((c) => c.people)).toEqual([[sara], [omar], [lina]]);
  });

  it("gives each message a status from the replies after it", () => {
    const list = buildConversations(messages);
    const status = (key: number): string[] => list[key]!.items.map((i) => i.status);
    expect(status(2)).toEqual(["answered", "awaiting_me", "awaiting_me"]);
    expect(status(1)).toEqual(["replied", "awaiting_them", "awaiting_them"]);
  });

  it("sets the conversation status from its last message and counts what waits for me", () => {
    const list = buildConversations(messages);
    expect(list.map((c) => [c.status, c.pending])).toEqual([["awaiting_me", 1], ["awaiting_them", 0], ["awaiting_me", 2]]);
  });

  it("keeps threads apart when the conversation id is missing", () => {
    const list = buildConversations([
      msg("a", "", "2026-11-01T10:00:00Z", true, [sara]),
      msg("b", "", "2026-11-02T10:00:00Z", false, [omar]),
    ]);
    expect(list.map((c) => c.items.map((i) => i.message.id))).toEqual([["b"], ["a"]]);
  });

  it("counts a reply from anyone in a group chat and lists every member once", () => {
    const [group] = buildConversations([
      msg("g1", "g", "2026-11-01T10:00:00Z", true, [lina, omar]),
      msg("g2", "g", "2026-11-02T10:00:00Z", false, [omar]),
    ]);
    expect(group?.items.map((i) => i.status)).toEqual(["answered", "awaiting_me"]);
    expect(group?.people).toEqual([omar, lina]);
  });

  it("knows a group from its member list when only one person wrote", () => {
    const hello: StoredMessage = { ...msg("g1", "2-abc", "2026-11-02T10:00:00Z", false, [lina]), to: [me, omar] };
    const list = buildConversations([msg("o", "c9", "2026-11-01T10:00:00Z", true, [sara]), hello]);
    expect(list[0]?.people).toEqual([lina, omar]);
    expect(list[0]?.items[0]?.counterpart).toEqual([lina]);
    expect(list[0]?.thread).toBe("https://www.linkedin.com/messaging/thread/2-abc/");
  });

  it("counts a person once when only some messages carry the profile link", () => {
    const [conv] = buildConversations([
      msg("a", "c1", "2026-11-01T10:00:00Z", false, [lina]),
      msg("b", "c1", "2026-11-02T10:00:00Z", false, [{ name: "Lina Haddad", slug: "" }]),
    ]);
    expect(conv?.people).toEqual([lina]);
  });

  it("searches names and messages, but never mixes words of different messages", () => {
    const [conv] = buildConversations(messages.filter((m) => m.conversationId === "c1"));
    const found = (query: string): boolean => conversationMatches(conv!, searchTerms(query));
    expect(["LINA haddad", "text 1", "Text 3", "lina 2", ""].map(found)).toEqual([true, true, true, true, true]);
    expect(["omar", "1 3"].map(found)).toEqual([false, false]);
  });

  it("reuses the result for the same message list", () => {
    const first = conversations(messages);
    expect(conversations(messages)).toBe(first);
  });
});

describe("manual conversation status", () => {
  const [sara1, omar1, lina1] = buildConversations(messages);

  it("uses the manual status until a newer message arrives", () => {
    const overrides = { [lina1!.key]: { status: "done" as const, at: lina1!.last.at } };
    expect(statusOf(lina1!, overrides)).toBe("done");
    const later = buildConversations([...messages, msg("8", "c1", "2026-11-08T10:00:00Z", false, [lina])]).find((c) => c.key === lina1!.key)!;
    expect(activeOverride(later, overrides)).toBeNull();
    expect(statusOf(later, overrides)).toBe("awaiting_me");
  });

  it("keeps the manual status when an export rewrites the same message time", () => {
    const overrides = { [lina1!.key]: { status: "done" as const, at: "2026-11-03T10:00:00.123Z" } };
    expect(statusOf(lina1!, overrides)).toBe("done");
  });

  it("maps active overrides of one-to-one chats to a contact direction", () => {
    const overrides = { [lina1!.key]: { status: "done" as const, at: lina1!.last.at }, [omar1!.key]: { status: "awaiting_me" as const, at: omar1!.last.at } };
    const map = manualDirections(messages, overrides);
    expect(map.get("lina-haddad")).toBe("done");
    expect(map.get("omar-khalil")).toBe("them -> me");
    expect(map.has(sara1!.key)).toBe(false);
  });

  it("drops bad saved entries", () => {
    expect(sanitizeInbox({ a: { status: "done", at: "2026-11-01" }, b: { status: "nope", at: "x" }, c: { status: "done" }, d: "x" })).toEqual({ a: { status: "done", at: "2026-11-01" } });
    expect(sanitizeInbox(null)).toEqual({});
  });
});
