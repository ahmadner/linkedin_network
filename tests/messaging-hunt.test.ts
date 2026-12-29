import { describe, expect, it } from "vitest";
import { isStale } from "../src/core/conversation";
import { emptyHistory } from "../src/core/history";
import { activeOverride, buildConversations, manualDirections } from "../src/core/inbox";
import { buildInsights, recentActivity } from "../src/core/insights";
import { MessageBuilder, sincePhrase, tidy, withArticle, type MessageContext } from "../src/core/messages";
import { opportunitySignals, suggestPeople, worthStarting } from "../src/core/opportunities";
import { PlayWriter } from "../src/core/plays";
import { defaultProfile } from "../src/core/profile";
import { TEMPLATE_IDS, TemplateBuilder } from "../src/core/templates";
import type { Contact, ContactHistory, ConversationAnalysis, Party, Profile, StoredMessage, Tracking } from "../src/core/types";

const TODAY = "2026-11-28";
const me: Party = { name: "Me", slug: "me" };

function profile(patch: Partial<Profile["me"]> = {}): Profile {
  const p = defaultProfile();
  Object.assign(p.me, { first_name: "Ahmad", current_role: "Backend Engineer", ...patch });
  return p;
}

function person(id: string, patch: Partial<Omit<Contact, "history" | "tracking">> & { history?: Partial<ContactHistory>; tracking?: Partial<Tracking> } = {}): Contact {
  return {
    id, idx: 0, fullName: id, greetingName: id, slug: id, companyClean: "Acme", companyKey: "", companyKeys: [], industry: "Unknown", positionPrimary: "Recruiter", positionClean: "Recruiter",
    function: "HR & Recruiting", bucket: "A", score: 50, isRecruiter: false, isDecisionMaker: false, daysSinceContact: null, connectedDate: null, contactedBefore: false, mode: "cold", archetypeLabel: "",
    ...patch,
    history: { ...emptyHistory(), ...patch.history },
    tracking: { status: "Not started", dateSent: "", replied: "", nextStep: "", notes: "", tags: [], ...patch.tracking },
  } as unknown as Contact;
}

let seq = 0;

function msg(conv: string, at: string, outgoing: boolean, other: Party[], content = "hi"): StoredMessage {
  seq += 1;
  return { id: `h${seq}`, conversationId: conv, at, outgoing, from: outgoing ? me : other[0]!, to: outgoing ? other : [me, ...other.slice(1)], content, origin: "linkedin" };
}

const lina: Party = { name: "Lina Haddad", slug: "lina" };
const omar: Party = { name: "Omar Khalil", slug: "omar" };

const context: MessageContext = { greetingName: "Lina", theirRole: "Recruiter", company: "Acme", industry: "Unknown", function: "HR & Recruiting", archetype: "recruiter", mode: "cold", daysSince: null };

describe("generated text", () => {
  it("keeps the space before names that start with a dot", () => {
    expect(tidy("I am a .NET Developer , ok .")).toBe("I am a .NET Developer, ok.");
    expect(new MessageBuilder(profile({ current_role: ".NET Developer" })).build(context).message_ar).toContain("أنا .NET Developer");
  });

  it("picks a or an by sound", () => {
    const roles = ["AI Engineer", "HR Manager", "QA Engineer", "UX Designer", "UI Designer", "University Lecturer", "iOS Developer", "Engineer", "Backend Engineer", "SEO Specialist", "MERN Developer", "DATA ENGINEER"];
    expect(roles.map((r) => withArticle(r).split(" ")[0])).toEqual(["an", "an", "a", "a", "a", "a", "an", "an", "a", "an", "a", "a"]);
    const p = profile({ target_roles: ["AI Engineer"] });
    const extra = { jobTitle: "", jobLink: "" };
    expect(new TemplateBuilder(p).build("job_inquiry", person("x"), extra).en).toContain("looking for an AI Engineer role");
    expect(new TemplateBuilder(p).build("advice", person("x"), extra).en).toContain("towards an AI Engineer role");
    expect(new PlayWriter(p).build({ kind: "direct", person: person("x"), target: null, company: "Acme" }).en).toContain("looking for an AI Engineer role");
  });

  it("does not use the empty-profile phrase as a job title", () => {
    const empty = defaultProfile();
    for (const id of TEMPLATE_IDS) {
      const text = new TemplateBuilder(empty).build(id, person("x"), { jobTitle: "", jobLink: "" });
      expect(text.en).not.toMatch(/related field roles?\b|a working/);
      expect(text.ar).not.toMatch(/(?:دور|كـ) مهتم/);
    }
    for (const kind of ["intro", "direct", "expand"] as const) {
      const text = new PlayWriter(empty).build({ kind, person: person("x"), target: person("y"), company: "Acme" });
      expect(text.en).not.toMatch(/related field (?:roles?|opportunities)|a working/);
      expect(text.ar).not.toMatch(/(?:دور|فرص) مهتم/);
    }
  });

  it("does not end with a comma when there is no signature", () => {
    const out = new MessageBuilder(defaultProfile()).build(context);
    expect(out.message_ar.endsWith("شكرًا لوقتك.")).toBe(true);
    expect(out.message_en.endsWith("Thanks for your time.")).toBe(true);
  });

  it("names my field to recruiters, not theirs", () => {
    const out = new MessageBuilder(profile()).build(context);
    expect(out.message_en).toContain("software engineering is exactly the space I am targeting");
    expect(out.message_ar).toContain("والتوظيف في مجال تطوير البرمجيات");
    const none = profile();
    none.targeting.target_functions = [];
    expect(new MessageBuilder(none).build(context).message_en).toContain("I am looking for a suitable role in my field");
  });

  it("does not talk about openings when the goal is not a job", () => {
    const p = profile();
    p.targeting.goal = "sales";
    const out = new MessageBuilder(p).build(context);
    expect(`${out.note_en} ${out.message_en}`).not.toMatch(/openings|targeting/);
    expect(`${out.note_ar} ${out.message_ar}`).not.toMatch(/الشواغر|بدور عليه/);
  });

  it("does not say my network is at their company", () => {
    const out = new MessageBuilder(profile()).build({ ...context, archetype: "generic" });
    expect(out.note_en).not.toContain("network at Acme");
    expect(out.note_ar).not.toContain("المهنية في Acme");
  });

  it("thanks for past help or chat only after a two-way conversation", () => {
    const invited = person("x", { contactedBefore: true, history: { invitationSent: true } });
    const spoke = person("x", { contactedBefore: true, history: { sentByMe: 1, received: 1 } });
    const extra = { jobTitle: "", jobLink: "" };
    const templates = new TemplateBuilder(profile());
    const plays = new PlayWriter(profile());
    expect(templates.build("referral", invited, extra).en).not.toContain("I hope you are doing well");
    expect(templates.build("referral", spoke, extra).en).toContain("I hope you are doing well");
    expect(plays.build({ kind: "direct", person: invited, target: null, company: "Acme" }).ar).not.toContain("حكينا السابق");
    expect(plays.build({ kind: "direct", person: spoke, target: null, company: "Acme" }).ar).toContain("حكينا السابق");
  });

  it("has a two month step between one and three months", () => {
    expect([10, 20, 40, 60, 74, 90, 400].map((d) => sincePhrase(d, "en"))).toEqual([
      "a few days ago", "a few weeks ago", "about a month ago", "about 2 months ago", "about 2 months ago", "about 3 months ago", "about a year ago",
    ]);
    expect(sincePhrase(60, "ar")).toBe("قبل شهرين");
  });

  it("keeps the follow-up inside the message limit", () => {
    const p = profile();
    p.messaging.message_char_limit = 200;
    expect(new MessageBuilder(p).build({ ...context, greetingName: "Abdulrahman Mohammad Abdullah" }).followup_en.length).toBeLessThanOrEqual(200);
  });
});

describe("inbox", () => {
  it("keeps a manual status and a fresh analysis when the export replaces a synced message", () => {
    const [conv] = buildConversations([msg("c", "2026-11-20T10:00:05Z", false, [lina])]);
    const synced = "2026-11-20T10:00:05.123Z";
    expect(activeOverride(conv!, { [conv!.key]: { status: "done", at: synced } })?.status).toBe("done");
    expect(isStale({ messageCount: 1, lastMessageAt: synced } as ConversationAnalysis, conv!.items.map((i) => i.message))).toBe(false);
  });

  it("lists silent members of a group I never wrote in", () => {
    const list = buildConversations([msg("g", "2026-11-20T10:00:00Z", false, [omar, lina]), msg("c", "2026-11-19T10:00:00Z", true, [lina])]);
    expect(list[0]!.people).toEqual([omar, lina]);
    expect(list[1]!.people).toEqual([lina]);
  });

  it("gives a manual status to a contact known by name only, unless the name belongs to someone else", () => {
    const messages = [msg("c", "2026-11-20T10:00:00Z", false, [lina])];
    const inbox = { "c|c": { status: "done" as const, at: "2026-11-20T10:00:00Z" } };
    expect(manualDirections(messages, inbox, new Set()).get("linahaddad")).toBe("done");
    expect(manualDirections(messages, inbox, new Set(["lina"])).get("linahaddad")).toBeUndefined();
  });
});

describe("signals", () => {
  const signals = (messages: StoredMessage[], contacts: Contact[] = [], analyses: Record<string, ConversationAnalysis> = {}) =>
    opportunitySignals({ contacts, messages, analyses, inbox: {}, today: TODAY });

  it("does not read the end of a normal Arabic word as CV", () => {
    expect(signals([msg("a", "2026-11-20T10:00:00Z", false, [lina], "مكتبنا الرئيسي في عمان")])).toHaveLength(0);
    for (const text of ["ابعتلي السي في", "سي في لو سمحت", "عنا فرصة شغل"]) expect(signals([msg("a", "2026-11-20T10:00:00Z", false, [lina], text)])).toHaveLength(1);
  });

  it("shows one card for a person with two conversations", () => {
    const contact = person("lina", { fullName: "Lina Haddad" });
    const out = signals([msg("a", "2026-11-20T10:00:00Z", false, [lina], "send your CV"), msg("b", "2026-11-22T10:00:00Z", false, [lina], "we are hiring")], [contact]);
    expect(out.map((s) => s.key)).toEqual(["c|b"]);
  });

  it("does not link a stranger to a contact with the same name and another profile", () => {
    const contact = person("lina", { fullName: "Lina Haddad" });
    const stranger: Party = { name: "Lina Haddad", slug: "lina-2" };
    const cv = msg("b", "2026-11-22T10:00:00Z", false, [stranger], "send your CV");
    expect(signals([msg("a", "2026-11-20T10:00:00Z", false, [lina]), cv], [contact])[0]!.contact).toBeNull();
    expect(signals([cv], [contact])[0]!.contact!.id).toBe("lina");
  });

  it("drops the AI next step once a newer message arrives", () => {
    const analysis = { stage: "opportunity", lastMessageAt: "2026-11-20T10:00:00Z", next_step_ar: "ابعت السيرة" } as ConversationAnalysis;
    const first = msg("a", "2026-11-20T10:00:00Z", false, [lina]);
    const key = { "conversation:c|a": analysis };
    expect(signals([first], [], key)[0]!.nextStep).toBe("ابعت السيرة");
    expect(signals([first, msg("a", "2026-11-21T10:00:00Z", true, [lina])], [], key)[0]!.nextStep).not.toBe("ابعت السيرة");
  });

  it("quotes the matched words after many blank lines", () => {
    const text = `${"a\n\n\n\n\n".repeat(60)} send your CV ${"b ".repeat(200)}`;
    expect(signals([msg("a", "2026-11-20T10:00:00Z", false, [lina], text)])[0]!.quote).toContain("CV");
  });
});

describe("suggestions", () => {
  it("leaves out closed people and conversations marked as done", () => {
    const nudge = { mode: "nudge" as const, daysSinceContact: 20 };
    const list = suggestPeople([
      person("ok", nudge),
      person("closed", { ...nudge, tracking: { status: "Closed - no fit" } }),
      person("done", { ...nudge, history: { lastDirection: "done" } }),
      person("closed-cold", { tracking: { status: "Closed - no fit" } }),
    ]);
    expect(list.map((s) => s.contact.id)).toEqual(["ok"]);
  });

  it("does not let many starts or people I owe a reply hide the follow-ups", () => {
    const owed = [1, 2].map((n) => person(`owed${n}`, { companyKey: "acme", score: 90, mode: "reconnect", daysSinceContact: 100, history: { lastDirection: "them -> me", received: 1, sentByMe: 1 } }));
    const starts = Array.from({ length: 250 }, (_, i) => person(`s${i}`, { score: 80 }));
    const contacts = [...owed, ...starts, person("acme-start", { companyKey: "acme", score: 60 }), person("late", { bucket: "C", score: 30, mode: "nudge", daysSinceContact: 20 })];
    const insights = buildInsights({ contacts, messages: [], posts: [], drafts: [], postsPerWeek: 0, profile: defaultProfile(), dataAt: "", today: TODAY });
    expect(insights.followUps.top.map((s) => s.contact.id)).toEqual(["late"]);
    expect(insights.starts.total).toBe(251);
    expect(contacts.filter(worthStarting).some((c) => c.id === "acme-start")).toBe(true);
  });
});

describe("recent activity", () => {
  it("counts a person once over the four weeks", () => {
    const out = recentActivity([
      msg("a", "2026-11-27T10:00:00Z", true, [lina]),
      msg("a", "2026-11-18T10:00:00Z", true, [lina]),
      msg("a", "2026-11-05T10:00:00Z", false, [lina]),
      msg("b", "2026-10-20T10:00:00Z", true, [omar]),
    ], TODAY);
    expect(out).toEqual({ messaged: 1, heard: 1, previousMessaged: 1 });
  });
});
