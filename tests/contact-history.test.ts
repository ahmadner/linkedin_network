import { describe, expect, it } from "vitest";
import { conversationIndex } from "../src/core/conversations";
import { emptyDataset, mergeExport, mergeSync, needsHistory, sanitizeSyncPayload } from "../src/core/dataset";
import { conversations } from "../src/core/inbox";
import { analyze } from "../src/core/pipeline";
import { sanitizeProfile } from "../src/core/profile";
import type { Dataset, Tracking } from "../src/core/types";
import { importExport } from "../src/io/exportImport";
import { sampleProfile } from "./helpers";

const ME = { name: "Ahmad Nueirat", slug: "ahmad-nueirat" };
const MY_URL = "https://www.linkedin.com/in/ahmad-nueirat";
const CONNECTIONS = "First Name,Last Name,URL,Email Address,Company,Position,Connected On";
const MESSAGES = "CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,SUBJECT,CONTENT,FOLDER";
const INVITATIONS = "From,To,Sent At,Message,Direction,inviterProfileUrl,inviteeProfileUrl";

interface Party { name: string; slug: string }

const person = (first: string, last: string, slug: string): string => `${first},${last},https://www.linkedin.com/in/${slug},,Acme,Engineer,14 Mar 2024`;

async function load(files: { connections: string[]; messages?: string[]; invitations?: string[]; profile?: string }): Promise<Dataset> {
  const encode = (header: string, rows: string[]): Uint8Array => new TextEncoder().encode([header, ...rows].join("\n"));
  const list = [
    { name: "Connections.csv", bytes: encode(CONNECTIONS, files.connections) },
    { name: "Profile.csv", bytes: encode("First Name,Last Name", [files.profile ?? "Ahmad,Nueirat"]) },
    { name: "messages.csv", bytes: encode(MESSAGES, files.messages ?? []) },
    { name: "Invitations.csv", bytes: encode(INVITATIONS, files.invitations ?? []) },
  ];
  return mergeExport(emptyDataset(), await importExport(list, "test"));
}

function sync(dataset: Dataset, messages: Array<{ conversation?: string; at?: string; from?: Party; to?: Party[] }>): Dataset {
  return mergeSync(dataset, sanitizeSyncPayload({
    collectedAt: "2026-11-27T10:00:00Z",
    owner: ME,
    connections: [],
    messages: messages.map((m, i) => ({
      id: `m${i}`, conversationId: `urn:li:msg_conversation:(urn:li:fsd_profile:ME,${m.conversation ?? "2-new"})`, at: m.at ?? `2026-11-2${i}T09:00:00.000Z`,
      from: m.from ?? ME, to: m.to ?? [], content: "hello",
    })),
  }));
}

function contacts(dataset: Dataset, tracking: Record<string, Tracking> = {}) {
  return analyze({ dataset, profile: sanitizeProfile(sampleProfile()), overrides: {}, tracking, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-11-27" }).contacts;
}

describe("contacts that were already messaged are never a first contact", () => {
  it("when an invitation was saved under an older name", async () => {
    const dataset = await load({
      connections: [person("Ali", "Barakat", "ali-barakat")],
      invitations: [`Ahmad Nueirat,Ali B. DevOps,"4/27/22, 10:05 AM",,OUTGOING,${MY_URL},https://www.linkedin.com/in/ali-barakat`],
    });
    const synced = sync(dataset, [{ to: [{ name: "Ali Barakat", slug: "" }] }]);
    const ali = contacts(synced)[0]!;
    expect(ali.mode).toBe("nudge");
    expect(ali.history).toMatchObject({ sentByMe: 1, invitationSent: true });
    expect(conversationIndex(synced).of(ali)).toHaveLength(1);
  });

  it("when the synced name differs but the exported thread knows the profile", async () => {
    const dataset = await load({
      connections: [person("Lina", "Haddad", "lina-haddad")],
      messages: [`2-abc,,Lina H.,https://www.linkedin.com/in/lina-haddad,Ahmad Nueirat,${MY_URL},2026-10-01 09:00:00 UTC,,hi,INBOX`],
    });
    const synced = sync(dataset, [{ conversation: "2-abc", to: [{ name: "لينا حداد", slug: "" }] }, { conversation: "2-abc", to: [] }]);
    const lina = contacts(synced)[0]!;
    expect(lina.history).toMatchObject({ sentByMe: 2, received: 1, lastDirection: "me -> them" });
    expect(conversations(synced.messages)[0]!.people).toHaveLength(1);
  });

  it("when the profile link has Arabic letters", async () => {
    const dataset = await load({ connections: [person("Sara", "Ali", encodeURIComponent("سارة-علي"))] });
    const sara = contacts(sync(dataset, [{ to: [{ name: "سارة علي", slug: "سارة-علي" }] }]))[0]!;
    expect(sara.mode).toBe("nudge");
    expect(sara.historyMatch).toBe("profile URL");
  });

  it("when the name is not written in Latin or Arabic letters", async () => {
    const dataset = await load({ connections: [person("Иван", "Петров", "ivan-petrov"), person("José", "Núñez", "jose-nunez")] });
    const list = contacts(sync(dataset, [{ to: [{ name: "Иван Петров", slug: "" }] }, { conversation: "2-b", to: [{ name: "Jose Nunez", slug: "" }] }]));
    expect(list.map((c) => c.mode)).toEqual(["nudge", "nudge"]);
  });

  it("when the profile link changed after the message", async () => {
    const dataset = await load({
      connections: [person("Omar", "Khalil", "omar-khalil-new")],
      messages: [`2-o,,Ahmad Nueirat,${MY_URL},Omar Khalil,https://www.linkedin.com/in/omar-old,2026-10-01 09:00:00 UTC,,hi,INBOX`],
    });
    expect(contacts(dataset)[0]!.mode).toBe("nudge");
  });

  it("when the owner name in Profile.csv differs from the name in messages.csv", async () => {
    const row = (n: number, name: string, slug: string): string => `2-${n},,Ahmad Nueirat,${MY_URL},${name},https://www.linkedin.com/in/${slug},2026-10-01 09:00:00 UTC,,hi,INBOX`;
    const dataset = await load({
      profile: "أحمد,نعيرات",
      connections: [person("Omar", "Khalil", "omar-khalil"), person("Lina", "Haddad", "lina-haddad")],
      messages: [row(1, "Omar Khalil", "omar-khalil"), row(2, "Lina Haddad", "lina-haddad")],
    });
    expect(dataset.messages.every((m) => m.outgoing)).toBe(true);
    expect(contacts(dataset).map((c) => c.mode)).toEqual(["nudge", "nudge"]);
  });

  it("when the invitation carried a written note", async () => {
    const dataset = await load({
      connections: [person("Ali", "Barakat", "ali-barakat")],
      invitations: [`Ahmad Nueirat,Ali Barakat,"4/27/22, 10:05 AM",hello Ali,OUTGOING,${MY_URL},https://www.linkedin.com/in/ali-barakat`],
    });
    expect(contacts(dataset)[0]).toMatchObject({ mode: "nudge", history: { sentByMe: 1 } });
  });

  it("when the status says a message was sent but the date is empty", async () => {
    const dataset = await load({ connections: [person("Ali", "Barakat", "ali-barakat")] });
    const tracking = { "slug:ali-barakat": { status: "Message sent", dateSent: "", replied: "", nextStep: "", notes: "", tags: [] } };
    expect(contacts(dataset, tracking)[0]!.mode).toBe("nudge");
  });
});

describe("synced people whose profile link is a LinkedIn member id", () => {
  it("are kept and matched to their messages by name", () => {
    const payload = sanitizeSyncPayload({
      owner: ME,
      connections: [{ firstName: "Fadi", lastName: "Test", slug: "ACoAAB2222222222222222", headline: "Engineer at Acme", connectedAt: "2026-11-01", photo: "" }],
      messages: [{ id: "m1", conversationId: "c1", at: "2026-11-20T09:00:00.000Z", from: ME, to: [{ name: "Fadi Test", slug: "ACoAAB2222222222222222" }], content: "hello" }],
    });
    expect(contacts(mergeSync(emptyDataset(), payload)).map((c) => [c.fullName, c.mode])).toEqual([["Fadi Test", "nudge"]]);
  });
});

describe("contacts without messages stay a first contact", () => {
  it("does not hand messages of one contact to another with the same name", async () => {
    const dataset = await load({
      connections: [person("Omar", "Khalil", "omar-1"), person("Omar", "Khalil", "omar-2")],
      messages: [`2-o,,Ahmad Nueirat,${MY_URL},Omar Khalil,https://www.linkedin.com/in/omar-1,2026-10-01 09:00:00 UTC,,hi,INBOX`],
    });
    const bySlug = new Map(contacts(dataset).map((c) => [c.slug, c.mode]));
    expect(bySlug.get("omar-1")).toBe("nudge");
    expect(bySlug.get("omar-2")).toBe("cold");
  });

  it("does not count group messages written by someone else", async () => {
    const dataset = await load({ connections: [person("Omar", "Khalil", "omar"), person("Lina", "Haddad", "lina")] });
    const synced = sync(dataset, [{ from: { name: "Lina Haddad", slug: "lina" }, to: [ME, { name: "Omar Khalil", slug: "omar" }] }]);
    const bySlug = new Map(contacts(synced).map((c) => [c.slug, c]));
    expect(bySlug.get("lina")!.mode).toBe("reconnect");
    expect(bySlug.get("omar")!.mode).toBe("cold");
    expect(conversationIndex(synced).of(bySlug.get("omar")!)).toHaveLength(0);
  });
});

describe("full message history", () => {
  it("is asked for until one full read finishes, at most once a day when automatic", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    const { sync } = emptyDataset();
    expect(needsHistory(sync, true, now)).toBe(true);
    expect(needsHistory({ ...sync, historyTriedAt: "2026-12-29T11:00:00Z" }, true, now)).toBe(false);
    expect(needsHistory({ ...sync, historyTriedAt: "2026-12-29T11:00:00Z" }, false, now)).toBe(true);
    expect(needsHistory({ ...sync, historyTriedAt: "2026-12-28T11:00:00Z" }, true, now)).toBe(true);
    expect(needsHistory({ ...sync, historyAt: "2026-12-01T00:00:00Z" }, false, now)).toBe(false);
  });
});
