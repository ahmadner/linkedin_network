import { describe, expect, it } from "vitest";
import { emptyHistory } from "../src/core/history";
import { companyPlays, dormantContacts, networkGaps, opportunitySignals } from "../src/core/opportunities";
import { playPurpose, PlayWriter } from "../src/core/plays";
import { clampBucket, defaultProfile, sanitizeOverrides, sanitizeProfile } from "../src/core/profile";
import { derivedStage, newOpportunity, sanitizeOpportunities, trackingStatusFor } from "../src/core/tracker";
import type { CompanyRow, Contact, ContactHistory, Goal, StoredMessage } from "../src/core/types";

const TODAY = "2026-12-29";

function person(id: string, patch: Partial<Omit<Contact, "history">> & { history?: Partial<ContactHistory> } = {}): Contact {
  const companyKey = patch.companyKey ?? "acme";
  return {
    id, idx: 0, fullName: id, greetingName: id, slug: id, profileUrl: "", companyClean: "Acme", companyKey, companyKeys: [companyKey], companyAliases: [companyKey], industry: "Software & IT Services",
    positionPrimary: "Backend Developer", positionClean: "", function: "Engineering & Software", bucket: "B", score: 50, isRecruiter: false, isDecisionMaker: false,
    daysSinceContact: null, connectedDate: null, contactedBefore: false, historyMatch: "", mode: "cold", archetypeLabel: "",
    tracking: { status: "Not started", dateSent: "", replied: "", nextStep: "", notes: "", tags: [] },
    ...patch,
    history: { ...emptyHistory(), ...patch.history },
  } as unknown as Contact;
}

function company(key: string, name: string): CompanyRow {
  return { key, name, industry: "Software & IT Services", aliases: [], count: 1, bestScore: 50, avgScore: 50, topSeniority: "", topContact: "", topRole: "", hasRecruiter: false, decisionMakers: 0, functions: "", emails: 0 };
}

function incoming(id: string, at: string, who: string, conversationId = `2-${who}`): StoredMessage {
  return { id, conversationId, at, outgoing: false, from: { name: who, slug: who }, to: [{ name: "Me", slug: "me" }], content: "We have an opening, send your CV", origin: "linkedin" };
}

function profile(goal: Goal = "job_search", companies: string[] = ["Acme"]) {
  const p = defaultProfile();
  p.me.current_role = "Backend Engineer";
  p.me.cv_link = "https://example.com/cv";
  p.targeting.goal = goal;
  p.targeting.target_companies = companies;
  return p;
}

describe("gaps", () => {
  it("does not count an HR manager as a manager in my field", () => {
    const hr = person("hr", { function: "HR & Recruiting", isDecisionMaker: true, isRecruiter: true });
    const gap = networkGaps([hr], profile(), TODAY).find((g) => g.target === "Acme")!;
    expect(gap.recruiters).toBe(1);
    expect(gap.decisionMakers).toBe(0);
    expect(gap.needs).toContain("manager");
  });

  it("leaves out people from excluded companies", () => {
    const gap = networkGaps([person("x", { bucket: "X" })], profile(), TODAY).find((g) => g.kind === "industry" && g.target === "Software & IT Services")!;
    expect(gap.contacts).toBe(0);
  });

  it("says we talk only when the suggested person really does", () => {
    const closed = person("closed", { history: { sentByMe: 1, received: 1 } });
    closed.tracking = { ...closed.tracking, status: "Closed - no fit" };
    const gap = networkGaps([closed, person("cold")], profile(), TODAY).find((g) => g.target === "Acme")!;
    expect(gap.best!.id).toBe("cold");
    expect(gap.advice).not.toContain("وبتحكوا مع بعض");
  });
});

describe("company plans", () => {
  it("covers a target company where someone has a second job", () => {
    const both = person("both", { companyKey: "side", companyKeys: ["side", "acme"], isRecruiter: true });
    const plays = companyPlays([both], [company("side", "Side"), company("acme", "Acme")], profile("job_search", ["Acme", "Side"]));
    expect(plays.map((p) => p.company.key).sort()).toEqual(["acme", "side"]);
    expect(new Set(plays.map((p) => p.id)).size).toBe(2);
    expect(plays.find((p) => p.company.key === "side")!.id).toBe("direct|both|");
  });

  it("does not credit a headline role to the second company", () => {
    const both = person("both", { companyKey: "side", companyKeys: ["side", "acme"] });
    const text = new PlayWriter(profile()).build({ kind: "direct", person: both, target: null, company: "Acme" });
    expect(text.en).toContain("your work at Acme");
    expect(text.en).not.toContain("Backend Developer");
  });

  it("keeps the role when the company is written in another language", () => {
    const zain = person("z", { companyKey: "zain", companyAliases: ["Zain", "زين"] });
    expect(new PlayWriter(profile()).build({ kind: "direct", person: zain, target: null, company: "زين" }).en).toContain("Backend Developer");
  });

  it("does not ask someone who still owes me an answer from this month", () => {
    const waiting = (daysSinceContact: number) => person("w", { mode: "nudge", daysSinceContact, history: { sentByMe: 1 } });
    expect(companyPlays([waiting(5)], [company("acme", "Acme")], profile())).toHaveLength(0);
    expect(companyPlays([waiting(45)], [company("acme", "Acme")], profile())).toHaveLength(1);
  });
});

describe("dormant contacts", () => {
  const old = (id: string, patch: Partial<Contact> = {}) => person(id, { daysSinceContact: 200, ...patch, history: { ...emptyHistory(), sentByMe: 1, received: 1 } });

  it("leaves out excluded companies and does not stop at 30", () => {
    expect(dormantContacts([old("x", { bucket: "X", isRecruiter: true })], () => [])).toHaveLength(0);
    expect(dormantContacts(Array.from({ length: 45 }, (_, i) => old(`p${i}`)), () => [])).toHaveLength(45);
  });
});

describe("signals", () => {
  const base = { contacts: [person("lina")], analyses: {}, inbox: {}, today: TODAY };
  const ended = newOpportunity({ id: "signal|lina|", kind: "signal", contactId: "lina", targetId: "", company: "Acme", title: "t", stage: "closed", stageAt: "2026-12-20T00:00:00.000Z" });

  it("hides an ended opportunity until a new message arrives", () => {
    const opportunities = { [ended.id]: ended };
    expect(opportunitySignals({ ...base, opportunities, messages: [incoming("a", "2026-12-19T00:00:00.000Z", "lina")] })).toHaveLength(0);
    expect(opportunitySignals({ ...base, opportunities, messages: [incoming("b", "2026-12-21T00:00:00.000Z", "lina")] })).toHaveLength(1);
  });

  it("skips people from excluded companies", () => {
    expect(opportunitySignals({ ...base, contacts: [person("lina", { bucket: "X" })], messages: [incoming("a", "2026-12-19T00:00:00.000Z", "lina")] })).toHaveLength(0);
  });
});

describe("board stages", () => {
  const record = newOpportunity({ id: "direct|a|", kind: "direct", contactId: "a", targetId: "", company: "Acme", title: "t", createdAt: "2026-12-10T10:00:00.000Z" });
  const reply = incoming("r", "2026-12-12T00:00:00.000Z", "a");

  it("sees the reply when I marked it as sent after sending", () => {
    expect(derivedStage({ ...record, stage: "contacted", stageAt: "2026-12-11T00:00:00.000Z" }, null, [reply])).toBe("replied");
    expect(derivedStage({ ...record, stage: "contacted" }, null, [reply])).toBe("replied");
  });

  it("keeps a stage I moved back by hand until something new happens", () => {
    expect(derivedStage({ ...record, stage: "contacted", stageAt: "2026-12-13T00:00:00.000Z" }, null, [reply])).toBe("contacted");
  });

  it("moves the contact status back from a meeting and never lowers it otherwise", () => {
    expect(trackingStatusFor("replied", "Referred")).toBe("Replied");
    expect(trackingStatusFor("idea", "Meeting booked")).toBe("Not started");
    expect(trackingStatusFor("meeting", "Referred")).toBe("Referred");
    expect(trackingStatusFor("contacted", "Replied")).toBe("Replied");
    expect(trackingStatusFor("closed", "Replied")).toBe("Replied");
    expect(trackingStatusFor("contacted", "Closed - no fit")).toBe("Message sent");
  });

  it("keeps the stage time in a saved file", () => {
    const saved = { ...record, stageAt: "2026-12-13T00:00:00.000Z" };
    expect(sanitizeOpportunities({ [saved.id]: saved })[saved.id]!.stageAt).toBe(saved.stageAt);
  });
});

describe("goals", () => {
  it("does not talk about jobs when the goal is something else", () => {
    for (const goal of ["sales", "partnership", "networking"] as const) {
      const writer = new PlayWriter(profile(goal));
      for (const kind of ["intro", "direct", "expand", "signal"] as const) {
        const { ar, en } = writer.build({ kind, person: person("Sami"), target: person("Rana"), company: "Acme" });
        expect(en).not.toMatch(/hiring|role\b|\bCV\b|job/i);
        expect(ar).not.toMatch(/توظيف|بيوظ|دور على|السيرة|شاغر/);
        expect(playPurpose(kind, goal)).toContain("not looking for a job");
      }
    }
    expect(new PlayWriter(profile()).build({ kind: "direct", person: person("Sami"), target: null, company: "Acme" }).en).toContain("hiring");
  });
});

describe("profile values", () => {
  it("keeps the A, B and C limits in order", () => {
    const buckets = { A: 65, B: 45, C: 25 };
    expect(clampBucket(buckets, "A", 10)).toBe(46);
    expect(clampBucket(buckets, "B", 90)).toBe(64);
    expect(clampBucket(buckets, "C", -5)).toBe(0);
    expect(sanitizeProfile({ targeting: { buckets: { A: 0, B: 45, C: 25 } } }).targeting.buckets).toEqual(buckets);
  });

  it("reads goal names in any letter case and drops repeated companies", () => {
    const t = sanitizeProfile({ targeting: { target_industries: ["telecom", "Telecom"], target_functions: ["data & ai"], target_companies: ["Acme", "ACME Ltd."] } }).targeting;
    expect(t.target_industries).toEqual(["Telecom"]);
    expect(t.target_functions).toEqual(["Data & AI"]);
    expect(t.target_companies).toEqual(["Acme"]);
  });

  it("matches an industry correction to the company under any legal suffix", () => {
    expect(sanitizeOverrides({ "Foo Inc.": "Telecom" })).toEqual({ foo: "Telecom" });
  });
});
