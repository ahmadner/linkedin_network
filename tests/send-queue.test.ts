import { describe, expect, it } from "vitest";
import type { OutboxItem, OutboxJob } from "../extension/src/protocol";
import { emptyDataset, mergeSync, sanitizeSyncPayload } from "../src/core/dataset";
import { firstName, newCandidates, personalize } from "../src/core/outreach";
import { analyze } from "../src/core/pipeline";
import { defaultProfile } from "../src/core/profile";
import { canMessage, emptyQueue, invitedKeys, parseQueue, recipientOf, unsentDrafts, type MessageDraft, type SendQueue } from "../src/core/sendQueue";

const draft = (key: string, text = "hello"): MessageDraft => ({ key, slug: key, memberId: "", name: key, text });
const item = (key: string, extra: Partial<OutboxItem> = {}): OutboxItem => ({ key, kind: "message", slug: key, memberId: "", name: key, text: "hello", state: "pending", error: "", at: "", ...extra });

describe("send queue", () => {
  it("survives a reload and drops broken rows", () => {
    const saved: SendQueue = { messages: [draft("lina")], note: "hi", candidates: [{ slug: "", memberId: "ACoAAB1234567890abcdef", name: "Omar", headline: "", degree: "2nd", selected: false }] };
    expect(parseQueue(JSON.stringify(saved))).toEqual(saved);
    expect(parseQueue(null)).toEqual(emptyQueue());
    expect(parseQueue("{broken")).toEqual(emptyQueue());
    expect(parseQueue(JSON.stringify({ messages: [{ key: "x" }, 5], candidates: "no" }))).toEqual(emptyQueue());
  });

  it("does not offer an unconfirmed or repeated send again, but keeps a sure failure", () => {
    const items = [
      item("lina", { state: "failed", error: "LinkedIn did not confirm this send. Check on LinkedIn before sending it again." }),
      item("sami", { state: "failed", error: "Already sent to this person." }),
      item("omar", { state: "failed", error: "Could not find this person on LinkedIn" }),
    ];
    expect(unsentDrafts([draft("lina"), draft("sami"), draft("omar")], items).map((d) => d.key)).toEqual(["omar"]);
  });

  it("does not list people who already got an invitation", () => {
    const job: OutboxJob = { id: "j", kind: "invite", state: "done", items: [item("ACoAAB1234567890abcdef", { kind: "invite", state: "sent" })], startedAt: "", updatedAt: "", nextAt: 0, error: "" };
    const person = (slug: string, memberId = "") => ({ slug, memberId, name: "X", headline: "", degree: "2nd" });
    const known = new Set([...invitedKeys(job), "%d9%84%d9%8a%d9%86%d8%a7"]);
    expect(newCandidates([person("", "ACoAAB1234567890abcdef"), person("لينا"), person("new-one")], known).map((c) => c.slug)).toEqual(["new-one"]);
  });

  it("uses the first name without a title", () => {
    expect(["Dr. Ahmad Ali", "Eng Lina H", "د. سامر خليل", "محمد علي", "Msallam Omar"].map(firstName)).toEqual(["Ahmad", "Lina", "سامر", "محمد", "Msallam"]);
    expect(personalize("مرحبًا {name}، تشرفت", "Dr. Lina Haddad")).toBe("مرحبًا Lina، تشرفت");
  });
});

describe("people without a public link", () => {
  const url = "https://www.linkedin.com/in/ACoAAB1cDeFgHiJkLm";

  it("can be messaged by their LinkedIn member id, also after a reload", () => {
    const to = recipientOf({ slug: "", profileUrl: url });
    expect(to).toEqual({ slug: "", memberId: "ACoAAB1cDeFgHiJkLm" });
    const draft = { key: "member:acoaab1cdefghijklm", ...to, name: "Sara", text: "hi" };
    expect(parseQueue(JSON.stringify({ messages: [draft] })).messages).toEqual([draft]);
  });

  it("are left out when the stored id lost its letter case", () => {
    expect(canMessage({ slug: "", profileUrl: url.toLowerCase() })).toBe(false);
    expect(canMessage({ slug: "sara", profileUrl: "https://www.linkedin.com/in/sara" })).toBe(true);
  });

  it("keep the letter case of the id from a sync up to the contact", () => {
    const payload = sanitizeSyncPayload({ collectedAt: "2026-12-29T10:00:00Z", owner: {}, messages: [], notes: [], connections: [{ slug: "acoaab1cdefghijklm", memberId: "ACoAAB1cDeFgHiJkLm", firstName: "Sara", lastName: "Smith", headline: "Engineer", connectedAt: "2026-12-01" }] });
    const dataset = mergeSync(emptyDataset(), payload);
    const { contacts } = analyze({ dataset, profile: defaultProfile(), overrides: {}, tracking: {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-12-29" });
    expect(recipientOf(contacts[0]!).memberId).toBe("ACoAAB1cDeFgHiJkLm");
  });
});
