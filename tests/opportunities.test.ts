import { describe, expect, it } from "vitest";
import { emptyDataset, mergeExport } from "../src/core/dataset";
import { companyPlays, dormantContacts, linkedinPeopleSearch, networkGaps, opportunitySignals, suggestPeople } from "../src/core/opportunities";
import { PlayWriter } from "../src/core/plays";
import { derivedStage, effectiveStage, newOpportunity, sanitizeOpportunities } from "../src/core/tracker";
import { emptyHistory } from "../src/core/history";
import type { Contact, ContactHistory, StoredMessage } from "../src/core/types";
import { analyze } from "../src/core/pipeline";
import { sanitizeProfile } from "../src/core/profile";
import { importExport } from "../src/io/exportImport";
import { sampleFiles, sampleProfile } from "./helpers";

async function load(targets: { companies?: string[]; industries?: string[] } = {}) {
  const dataset = mergeExport(emptyDataset(), await importExport(sampleFiles(), "sample"));
  const profile = sanitizeProfile(sampleProfile());
  if (targets.companies) profile.targeting.target_companies = targets.companies;
  if (targets.industries) profile.targeting.target_industries = targets.industries;
  const analysis = analyze({ dataset, profile, overrides: {}, tracking: {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-11-27" });
  return { profile, ...analysis };
}

describe("network gaps", () => {
  it("flags targets with nobody, sorts them first and gives a LinkedIn search", async () => {
    const { contacts, profile } = await load({ companies: ["Microsoft", "Careem"], industries: ["Telecom", "Agriculture & Food"] });
    const gaps = networkGaps(contacts, profile);
    const careem = gaps.find((g) => g.target === "Careem")!;
    expect(careem.level).toBe("none");
    expect(careem.contacts).toBe(0);
    expect(careem.search).toBe(linkedinPeopleSearch("Technical Recruiter Careem"));
    expect(gaps.find((g) => g.target === "Microsoft")!.contacts).toBeGreaterThan(0);
    expect(gaps[0]!.level).toBe("none");
    const rank = gaps.map((g) => ["none", "weak", "ok"].indexOf(g.level));
    expect(rank).toEqual([...rank].sort((a, b) => a - b));
  });
});

describe("suggestions", () => {
  it("suggests people from the network with at most two per company and a reason", async () => {
    const { contacts } = await load();
    const people = suggestPeople(contacts);
    expect(people.length).toBeGreaterThan(0);
    const perCompany = new Map<string, number>();
    for (const p of people) {
      expect(p.reason.length).toBeGreaterThan(10);
      const key = p.contact.companyKey || p.contact.id;
      perCompany.set(key, (perCompany.get(key) ?? 0) + 1);
    }
    expect(Math.max(...perCompany.values())).toBeLessThanOrEqual(2);
    expect(people.every((p) => p.contact.bucket !== "X")).toBe(true);
  });

});

describe("company plays", () => {
  it("puts target companies first and names a real person for each move", async () => {
    const { contacts, companies, profile } = await load({ companies: ["Aramex"] });
    const plays = companyPlays(contacts, companies, profile);
    expect(plays[0]!.company.name).toBe("Aramex");
    expect(plays[0]!.targeted).toBe(true);
    for (const p of plays) {
      expect(p.person.companyKey).toBe(p.company.key);
      if (p.kind === "intro") expect(p.target).not.toBeNull();
      expect(p.reasons.length).toBeGreaterThan(1);
    }
  });

  it("asks a warm contact to introduce the user to an uncontacted recruiter at the same company", async () => {
    const { profile } = await load();
    profile.targeting.target_companies = ["Acme Software"];
    const warm = fake("warm", { companyKey: "acme software", history: { sentByMe: 2, received: 3 }, daysSinceContact: 12 });
    const recruiter = fake("rec", { companyKey: "acme software", isRecruiter: true, score: 70 });
    const row = { key: "acme software", name: "Acme Software", aliases: [], industry: "Software & IT Services", count: 2, bestScore: 70, avgScore: 50, topSeniority: "", topContact: "", topRole: "", hasRecruiter: true, decisionMakers: 0, functions: "", emails: 0 };
    const [play] = companyPlays([warm, recruiter], [row], profile);
    expect(play!.kind).toBe("intro");
    expect(play!.person.id).toBe("warm");
    expect(play!.target!.id).toBe("rec");
    const text = new PlayWriter(profile).build({ kind: "intro", person: warm, target: recruiter, company: "Acme Software" });
    expect(text.ar).toContain("rec");
    expect(text.en).toContain("Acme Software");
  });
});

function fake(id: string, patch: Partial<Omit<Contact, "history">> & { history?: Partial<ContactHistory> } = {}): Contact {
  return {
    id, idx: 0, fullName: id, greetingName: id, slug: id, profileUrl: "", companyClean: "Acme Software", companyKey: "", companyKeys: [], companyAliases: [], industry: "Software & IT Services",
    positionPrimary: "", positionClean: "", function: "Engineering & Software", bucket: "B", score: 50, isRecruiter: false, isDecisionMaker: false,
    daysSinceContact: null, connectedDate: null, contactedBefore: false, mode: "cold", archetypeLabel: "",
    ...(patch.companyKey ? { companyKeys: [patch.companyKey] } : {}),
    ...patch,
    history: { ...emptyHistory(), ...patch.history },
    tracking: { status: "Not started", dateSent: "", replied: "", nextStep: "", notes: "", tags: [] },
  } as unknown as Contact;
}

function message(id: string, at: string, outgoing: boolean, content: string, who = "lina"): StoredMessage {
  const party = { name: who, slug: who };
  const me = { name: "Me", slug: "me" };
  return { id, conversationId: `c-${who}`, at, outgoing, from: outgoing ? me : party, to: outgoing ? [party] : [me], content, origin: "export" };
}

describe("dormant contacts", () => {
  it("keeps valuable two-way relations that went quiet for 3 months", () => {
    const old = fake("old", { bucket: "A", daysSinceContact: 200, history: { sentByMe: 1, received: 2, lastDirection: "me -> them" } });
    const fresh = fake("fresh", { bucket: "A", daysSinceContact: 20, history: { sentByMe: 1, received: 2, lastDirection: "me -> them" } });
    const oneWay = fake("oneway", { bucket: "A", daysSinceContact: 200, history: { sentByMe: 3 } });
    const low = fake("low", { bucket: "D", daysSinceContact: 200, history: { sentByMe: 1, received: 1, lastDirection: "me -> them" } });
    const list = dormantContacts([old, fresh, oneWay, low], () => [message("m1", "2026-05-01T10:00:00Z", false, "hello")]);
    expect(list.map((d) => d.contact.id)).toEqual(["old"]);
    expect(list[0]!.lastText).toBe("hello");
  });
});

describe("opportunity signals", () => {
  const lina = fake("lina", { slug: "lina" });

  it("finds recent incoming messages about a job and says whose turn it is", () => {
    const messages = [message("a", "2026-11-20T09:00:00Z", true, "Hi Lina"), message("b", "2026-11-21T09:00:00Z", false, "We have an opening for a backend role, send me your CV")];
    const [s] = opportunitySignals({ contacts: [lina], messages, analyses: {}, inbox: {}, today: "2026-11-28" });
    expect(s!.contact!.id).toBe("lina");
    expect(s!.source).toBe("keywords");
    expect(s!.awaitingMe).toBe(true);
    expect(s!.quote).toContain("opening");
  });

  it("ignores old messages, outgoing-only talk and conversations marked done", () => {
    const old = [message("a", "2026-06-01T09:00:00Z", false, "send me your CV")];
    expect(opportunitySignals({ contacts: [lina], messages: old, analyses: {}, inbox: {}, today: "2026-11-28" })).toHaveLength(0);
    const mine = [message("b", "2026-11-25T09:00:00Z", true, "Is there a vacancy?")];
    expect(opportunitySignals({ contacts: [lina], messages: mine, analyses: {}, inbox: {}, today: "2026-11-28" })).toHaveLength(0);
    const done = [message("c", "2026-11-25T09:00:00Z", false, "شو رأيك تبعتلي السيرة الذاتية؟")];
    expect(opportunitySignals({ contacts: [lina], messages: done, analyses: {}, inbox: {}, today: "2026-11-28" })).toHaveLength(1);
    expect(opportunitySignals({ contacts: [lina], messages: done, analyses: {}, inbox: { "c|c-lina": { status: "done", at: "2026-11-26T00:00:00Z" } }, today: "2026-11-28" })).toHaveLength(0);
  });
});

describe("opportunity tracker", () => {
  const record = newOpportunity({ id: "intro|a|b", kind: "intro", contactId: "a", targetId: "b", company: "Acme", title: "t", createdAt: "2026-11-20T00:00:00.000Z" });

  it("moves forward from synced messages after it was created and never moves back", () => {
    const contact = { tracking: { status: "Not started" } } as Contact;
    expect(derivedStage(record, contact, [message("x", "2026-11-10T00:00:00Z", true, "old")])).toBe("idea");
    expect(derivedStage(record, contact, [message("y", "2026-11-21T00:00:00Z", true, "hi")])).toBe("contacted");
    expect(derivedStage(record, contact, [message("y", "2026-11-21T00:00:00Z", true, "hi"), message("z", "2026-11-22T00:00:00Z", false, "sure")])).toBe("replied");
    expect(effectiveStage({ ...record, stage: "meeting" }, contact, [])).toBe("meeting");
    expect(effectiveStage({ ...record, stage: "closed" }, contact, [message("z", "2026-11-22T00:00:00Z", false, "sure")])).toBe("closed");
    expect(derivedStage(record, { tracking: { status: "Referred" } } as Contact, [])).toBe("meeting");
  });

  it("drops broken records when it reads a saved file", () => {
    const out = sanitizeOpportunities({ ok: record, bad: { ...record, stage: "won" }, empty: { kind: "intro" } });
    expect(Object.keys(out)).toEqual(["ok"]);
  });
});
