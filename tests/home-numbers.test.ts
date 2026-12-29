import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Draft, Post } from "../src/core/content";
import { awaitingThem, emptyHistory, outreachMode } from "../src/core/history";
import { buildInsights, joinedRecently, outreachFunnel, publishedPosts, repliesDue, repliesStale, weeklyPulse } from "../src/core/insights";
import { followUpDue, worthStarting } from "../src/core/opportunities";
import { defaultProfile } from "../src/core/profile";
import { prepareTargeting, scoreContact, type ScoreInput } from "../src/core/scoring";
import { messageActivity, networkGrowth } from "../src/core/stats";
import type { CompanyRow, Contact, ContactHistory, StoredMessage } from "../src/core/types";
import { niceMax } from "../src/ui/charts";
import { ago } from "../src/ui/context";
import { largestCompanies } from "../src/ui/views/dashboard";

const TODAY = "2026-12-29";
const IN = "them -> me";
const OUT = "me -> them";

type Patch = Partial<Omit<Contact, "history">> & { history?: Partial<ContactHistory>; status?: string };

function person(id: string, { history, status, ...patch }: Patch = {}): Contact {
  return {
    id, idx: 0, fullName: id, companyKey: "", companyKeys: [], bucket: "A", fitBucket: patch.bucket ?? "A", mode: "cold", score: 0, daysSinceContact: null, connectedDate: null,
    ...patch,
    history: { ...emptyHistory(), ...history },
    tracking: { status: status ?? "Not started", dateSent: "", replied: "", nextStep: "", notes: "", tags: [] },
  } as unknown as Contact;
}

const heard = { lastDirection: IN, received: 1 };
const wrote = { lastDirection: OUT, sentByMe: 1 };

const PEOPLE = [
  ...Array.from({ length: 5 }, (_, i) => person(`late${i}`, { companyKey: "acme", mode: "nudge", daysSinceContact: 20, history: wrote })),
  person("early", { mode: "nudge", daysSinceContact: 3, history: wrote }),
  person("closed", { mode: "nudge", daysSinceContact: 20, history: wrote, status: "Closed - no fit" }),
  person("done", { mode: "nudge", daysSinceContact: 20, history: { ...wrote, lastDirection: "done" } }),
  person("reply", { mode: "reconnect", daysSinceContact: 30, history: heard }),
  person("stale", { mode: "reconnect", daysSinceContact: 31, history: heard }),
  person("undated", { mode: "reconnect", history: heard }),
  person("invited", { daysSinceContact: 2, history: { lastDirection: IN, invitationReceived: true } }),
  person("old", { mode: "reconnect", daysSinceContact: 120, history: { ...wrote, received: 1 } }),
  ...Array.from({ length: 4 }, (_, i) => person(`cold${i}`, { companyKey: "acme", connectedDate: i < 2 ? "2026-12-20" : "2026-11-29" })),
];

function insights(patch: Partial<Parameters<typeof buildInsights>[0]> = {}) {
  return buildInsights({ contacts: PEOPLE, messages: [], posts: [], drafts: [], postsPerWeek: 2, profile: defaultProfile(), dataAt: "", today: TODAY, ...patch });
}

const ids = (test: (c: Contact) => boolean): string[] => PEOPLE.filter(test).map((c) => c.id);

describe("home counts and the lists they open", () => {
  it("counts every matching person, not only the few it shows", () => {
    const i = insights();
    expect(i.followUps.total).toBe(ids(followUpDue).length);
    expect(ids(followUpDue)).toEqual(["late0", "late1", "late2", "late3", "late4"]);
    expect(i.followUps.top).toHaveLength(2);
    expect(i.starts.total).toBe(ids(worthStarting).length);
    expect(ids(worthStarting)).toEqual(["invited", "old", "cold0", "cold1", "cold2", "cold3"]);
    expect(i.steps.find((s) => s.kind === "follow_up")!.count).toBe(5);
  });

  it("splits replies into this month and older with nobody lost", () => {
    const { backlog } = insights();
    expect(ids(repliesDue)).toEqual(["reply"]);
    expect(ids(repliesStale)).toEqual(["stale", "undated"]);
    expect([backlog.fresh, backlog.stale]).toEqual([1, 2]);
  });

  it("leaves closed and finished conversations out of the waiting list", () => {
    expect(ids(awaitingThem)).toEqual(["late0", "late1", "late2", "late3", "late4", "early"]);
  });

  it("opens the same new people it counts", () => {
    expect(PEOPLE.filter((c) => joinedRecently(c, TODAY)).length).toBe(insights().growth.last30);
    expect(insights().growth.last30).toBe(2);
  });
});

describe("follow-up advice", () => {
  it("says the same waiting time as the home page", () => {
    const at = (lastContact: string): string => outreachMode({ ...emptyHistory(), ...wrote, lastContact }, TODAY, true).adviceAr;
    expect(at("2026-12-25")).toContain("استنى أسبوع");
    expect(at("2026-12-22")).toContain("تذكير قصير");
  });
});

describe("funnel", () => {
  const input: ScoreInput = {
    seniority: "Manager", seniorityRank: 70, function: "Engineering & Software", allFunctions: [], industry: "", companies: ["Acme"], companyKeys: ["acme"], companyClean: "Acme",
    emailValid: false, connectedDate: null, companyContactCount: 1, isRecruiter: false, mode: "cold", daysSinceContact: null,
  };

  it("keeps people whose score dropped only because I wrote to them", () => {
    const targeting = prepareTargeting({ ...defaultProfile().targeting, target_functions: ["Engineering & Software"] });
    const before = scoreContact(input, targeting, TODAY);
    const after = scoreContact({ ...input, mode: "nudge", daysSinceContact: 5 }, targeting, TODAY);
    expect(after.score).toBeLessThan(before.score);
    expect(after.fitBucket).toBe(before.bucket);
    const funnel = outreachFunnel([person("a", { bucket: "C", fitBucket: "B", history: wrote })]);
    expect(funnel.stages.map((s) => s.count)).toEqual([1, 1, 0, 0]);
  });
});

describe("published drafts", () => {
  const draft = (publishedAt: string): Draft => ({ status: "published", publishedAt }) as Draft;
  const post = (at: string): Post => ({ at }) as Post;

  it("counts a published draft once, before and after its post is synced", () => {
    const drafts = [draft("2026-12-28T10:00:00Z")];
    expect(publishedPosts([], drafts)).toHaveLength(1);
    expect(publishedPosts([post("2026-12-28T09:00:00Z")], drafts)).toHaveLength(1);
    expect(publishedPosts([post("2026-12-01T09:00:00Z")], drafts)).toHaveLength(2);
  });
});

describe("local days", () => {
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "Asia/Amman";
  });
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("puts a message sent after midnight on the local day and month", () => {
    const message = { at: "2026-11-30T22:30:00Z", outgoing: true, to: [{ name: "Lina", slug: "lina" }], from: { name: "Me", slug: "me" } } as StoredMessage;
    expect(messageActivity([message]).map((p) => p.month)).toEqual(["2026-12"]);
    expect(weeklyPulse([message], [], "2026-12-01").at(-1)!.messaged).toBe(1);
  });
});

describe("indicators", () => {
  it("runs the monthly charts up to this month", () => {
    const contacts = [person("a", { connectedDate: "2026-10-01" })];
    expect(networkGrowth(contacts, 36, TODAY).map((p) => p.added)).toEqual([1, 0, 0]);
    expect(messageActivity([{ at: "2026-11-05T10:00:00Z", outgoing: true } as StoredMessage], 18, TODAY).at(-1)).toEqual({ month: "2026-12", sent: 0, received: 0 });
  });

  it("lists the companies with the most people first", () => {
    const rows = [{ name: "Best", count: 1 }, { name: "Big", count: 9 }] as CompanyRow[];
    expect(largestCompanies(rows)).toEqual([["Big", 9], ["Best", 1]]);
  });

  it("fits the chart scale to the data with whole ticks", () => {
    expect([3, 5, 10, 12, 45, 100, 210].map(niceMax)).toEqual([4, 6, 10, 12, 60, 100, 300]);
    for (let v = 1; v < 3000; v += 1) {
      expect(niceMax(v)).toBeGreaterThanOrEqual(v);
      expect(niceMax(v) / 2).toBe(Math.round(niceMax(v) / 2));
      expect(niceMax(v)).toBeLessThanOrEqual(Math.max(4, v * 1.6));
    }
  });

  it("writes ages in correct Arabic", () => {
    expect([2, 5, 15, 30, 60, 100, 364, 365, 800].map(ago)).toEqual(["قبل يومين", "قبل 5 أيام", "قبل 15 يوم", "قبل شهر", "قبل شهرين", "قبل 3 شهور", "قبل 11 شهر", "قبل سنة", "قبل سنتين"]);
  });
});
