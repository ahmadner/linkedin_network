import { afterEach, describe, expect, it } from "vitest";
import { classifyFunction, classifyIndustry, classifySeniority, isRecruiter } from "../src/core/classify";
import { emptyDataset, mergeExport, mergeSync, sanitizeSyncPayload } from "../src/core/dataset";
import { localDay } from "../src/core/dates";
import { analyze, newTracking, type AnalysisInput } from "../src/core/pipeline";
import { asStringList, defaultProfile } from "../src/core/profile";
import { tagCounts } from "../src/core/tags";
import { cleanCompany, cleanPosition, personKey, splitHeadline } from "../src/core/text";
import type { Contact, Dataset } from "../src/core/types";
import { importExport } from "../src/io/exportImport";

const ME = { name: "Ahmad Nueirat", slug: "ahmad-nueirat" };
const MY_URL = "https://www.linkedin.com/in/ahmad-nueirat";
const ID_A = "ACoAAA1111111111111aBc";
const ID_B = "ACoAAB2222222222222xYz";
const CONNECTIONS = "First Name,Last Name,URL,Email Address,Company,Position,Connected On";
const MESSAGES = "CONVERSATION ID,CONVERSATION TITLE,FROM,SENDER PROFILE URL,TO,RECIPIENT PROFILE URLS,DATE,SUBJECT,CONTENT,FOLDER";
const INVITATIONS = "From,To,Sent At,Message,Direction,inviterProfileUrl,inviteeProfileUrl";

interface Person { firstName: string; lastName: string; slug: string; headline?: string; connectedAt?: string; memberId?: string; photo?: string }

function sync(dataset: Dataset, people: Person[], messages: object[] = []): Dataset {
  return mergeSync(dataset, sanitizeSyncPayload({
    collectedAt: "2026-12-29T10:00:00Z",
    owner: ME,
    connections: people.map((p) => ({ headline: "Engineer", connectedAt: "2026-12-01", photo: "", ...p })),
    messages,
  }));
}

async function upload(current: Dataset, files: Record<string, string[]>): Promise<Dataset> {
  const list = Object.entries(files).map(([name, lines]) => ({ name, bytes: new TextEncoder().encode(lines.join("\n")) }));
  return mergeExport(current, await importExport(list, "test"));
}

function contacts(dataset: Dataset, extra: Partial<AnalysisInput> = {}): Contact[] {
  return analyze({ dataset, profile: defaultProfile(), overrides: {}, tracking: {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-12-29", ...extra }).contacts;
}

const noted = (notes: string) => ({ ...newTracking(), notes });

describe("people whose profile link is a member id", () => {
  it("stay separate when they share a name or have a name in another alphabet", () => {
    const dataset = sync(emptyDataset(), [
      { firstName: "Omar", lastName: "Khalil", slug: ID_A },
      { firstName: "Omar", lastName: "Khalil", slug: ID_B },
      { firstName: "Иван", lastName: "Петров", slug: "ACoAAC3333333333333333" },
      { firstName: "李", lastName: "小龙", slug: "ACoAAD4444444444444444" },
    ]);
    expect(contacts(dataset).map((c) => c.fullName).sort()).toEqual(["Omar Khalil", "Omar Khalil", "Иван Петров", "李 小龙"]);
  });

  it("keep their notes when the headline changes", () => {
    const first = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A, headline: "Engineer at Acme" }]);
    const { id } = contacts(first)[0]!;
    const second = sync(first, [{ firstName: "Omar", lastName: "Khalil", slug: ID_A.toLowerCase(), headline: "Engineer at Optimiza" }]);
    expect(second.connections).toHaveLength(1);
    expect(contacts(second, { tracking: { [id]: noted("call him") } })[0]).toMatchObject({ id, tracking: { notes: "call him" } });
  });

  it("keep what was saved under the older name based id", () => {
    const dataset = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A, headline: "Engineer at Optimiza" }]);
    expect(contacts(dataset, { tracking: { "name:omarkhalil|acme": noted("old") } })[0]!.tracking.notes).toBe("old");
    expect(contacts(dataset, { savedIds: ["name:omarkhalil|optimiza"] })[0]!.id).toBe("name:omarkhalil|optimiza");
  });

  it("give older saved data to one person only", () => {
    const dataset = sync(emptyDataset(), [
      { firstName: "Omar", lastName: "Khalil", slug: ID_B, connectedAt: "2026-12-20" },
      { firstName: "Omar", lastName: "Khalil", slug: ID_A, connectedAt: "2026-01-01" },
    ]);
    const list = contacts(dataset, { tracking: { "name:omarkhalil|": noted("old") } });
    expect(list.filter((c) => c.tracking.notes === "old").map((c) => c.connectedDate)).toEqual(["2026-01-01"]);
    expect(new Set(list.map((c) => c.id)).size).toBe(2);
  });

  it("do not pass a tracked status to someone else with the same name", () => {
    const dataset = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A }, { firstName: "Omar", lastName: "Khalil", slug: "omar-khalil", connectedAt: "2025-01-01" }]);
    const id = contacts(dataset).find((c) => !c.slug)!.id;
    const list = contacts(dataset, { tracking: { [id]: { ...newTracking(), status: "Message sent" } } });
    expect(list.map((c) => [c.slug, c.history.sentByMe]).sort()).toEqual([["", 1], ["omar-khalil", 0]]);
  });

  it("keep the letter case that the profile link needs", () => {
    const dataset = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A.toLowerCase(), memberId: ID_A }]);
    expect(contacts(dataset)[0]!.profileUrl).toBe(`https://www.linkedin.com/in/${ID_A}`);
  });
});

describe("the same person in the export and in the sync", () => {
  const photo = "https://media.licdn.com/dms/image/x";
  const row = (slug: string, on: string): string => `Omar,Khalil,https://www.linkedin.com/in/${slug},omar@example.com,Acme,Engineer,${on}`;

  it("is one contact with the public link, the email, the photo and the saved notes", async () => {
    const synced = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A, connectedAt: "2026-12-01", photo }]);
    const dataset = await upload(synced, { "Connections.csv": [CONNECTIONS, row("omar-khalil", "30 Nov 2026")] });
    expect(contacts(dataset)).toHaveLength(1);
    expect(contacts(dataset)[0]).toMatchObject({ id: "slug:omar-khalil", slug: "omar-khalil", email: "omar@example.com", companyClean: "Acme", photo });
    const before = contacts(synced)[0]!.id;
    expect(contacts(dataset, { tracking: { [before]: noted("hi") } })[0]!.tracking.notes).toBe("hi");
  });

  it("is not merged when the connection date differs or two people fit", async () => {
    const one = sync(emptyDataset(), [{ firstName: "Omar", lastName: "Khalil", slug: ID_A, connectedAt: "2026-12-01" }]);
    expect(contacts(await upload(one, { "Connections.csv": [CONNECTIONS, row("omar-khalil", "01 Jan 2024")] }))).toHaveLength(2);
    expect(contacts(await upload(one, { "Connections.csv": [CONNECTIONS, row("omar-1", "01 Dec 2026"), row("omar-2", "01 Dec 2026")] }))).toHaveLength(3);
  });
});

describe("merging data", () => {
  const message = `2-o,,Ahmad Nueirat,${MY_URL},Omar Khalil,https://www.linkedin.com/in/omar,2026-10-01 09:00:00 UTC,,hi,INBOX`;
  const invitation = `Ahmad Nueirat,Omar Khalil,"4/27/22, 10:05 AM",,OUTGOING,${MY_URL},https://www.linkedin.com/in/omar`;
  const connections = [CONNECTIONS, "Omar,Khalil,https://www.linkedin.com/in/omar,,Acme,Engineer,14 Mar 2024"];

  it("keeps exported messages and invitations when a later upload has only connections", async () => {
    const full = await upload(emptyDataset(), { "Connections.csv": connections, "messages.csv": [MESSAGES, message], "Invitations.csv": [INVITATIONS, invitation] });
    const later = await upload(full, { "Connections.csv": connections });
    expect([later.messages.length, later.invitations.length]).toEqual([1, 1]);
    const empty = await upload(full, { "Connections.csv": connections, "messages.csv": [MESSAGES], "Invitations.csv": [INVITATIONS] });
    expect([empty.messages.length, empty.invitations.length]).toEqual([0, 0]);
  });

  it("replaces a guessed owner with the one from Profile.csv", async () => {
    const guessed = await upload(emptyDataset(), { "Connections.csv": connections, "messages.csv": [MESSAGES, `2-o,,Omar Khalil,https://www.linkedin.com/in/omar,Ahmad Nueirat,${MY_URL},2026-10-01 09:00:00 UTC,,hi,INBOX`] });
    expect(guessed.owner.name).toBe("Omar Khalil");
    const fixed = await upload(guessed, { "Connections.csv": connections, "Profile.csv": ["First Name,Last Name", "Ahmad,Nueirat"], "messages.csv": [MESSAGES, message] });
    expect(fixed.owner).toEqual({ ...ME, identityMethod: "Profile.csv" });
  });

  it("keeps two different messages that were sent in the same second", () => {
    const sent = (id: string, content: string) => ({ id, conversationId: "2-o", at: "2026-12-20T09:00:00.100Z", from: ME, to: [{ name: "Omar", slug: "omar" }], content });
    const first = sync(emptyDataset(), [], [sent("a", "here is my cv"), sent("b", "thanks")]);
    expect(first.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(sync(first, [], [sent("a", "here is my cv"), sent("other-id", " thanks ")]).messages).toHaveLength(2);
  });
});

describe("history", () => {
  const omar = { firstName: "Omar", lastName: "Khalil", slug: "omar" };
  const message = (id: string, at: string, mine: boolean) => ({ id, conversationId: "2-o", at, from: mine ? ME : { name: "Omar Khalil", slug: "omar" }, to: [mine ? { name: "Omar Khalil", slug: "omar" } : ME], content: id });
  const tracking = { "slug:omar": { ...newTracking(), status: "Message sent", dateSent: "2026-12-20" } };

  it("sees a reply that came on the same day the message was sent from the tool, and counts it once", () => {
    const dataset = sync(emptyDataset(), [omar], [message("a", "2026-12-20T09:00:00.000Z", true), message("b", "2026-12-20T12:00:00.000Z", false)]);
    expect(contacts(dataset, { tracking })[0]!.history).toMatchObject({ sentByMe: 1, received: 1, lastDirection: "them -> me" });
  });

  it("still trusts a newer send that was not synced yet", () => {
    const dataset = sync(emptyDataset(), [omar], [message("b", "2026-12-10T12:00:00.000Z", false)]);
    expect(contacts(dataset, { tracking })[0]!.history).toMatchObject({ sentByMe: 1, received: 1, lastDirection: "me -> them", lastContact: "2026-12-20" });
  });

  it("writes the time since the last contact in proper Arabic", () => {
    const advice = (day: string) => contacts(sync(emptyDataset(), [omar], [message("a", `${day}T12:00:00.000Z`, true)]))[0]!.outreachAdviceAr;
    expect(["2026-12-29", "2026-12-28", "2026-12-27", "2026-12-24", "2026-12-10"].map((d) => /^بعتتله (.+?) وما رد/.exec(advice(d))![1])).toEqual(["اليوم", "مبارح", "قبل يومين", "قبل 5 أيام", "قبل 19 يوم"]);
  });

  describe("time zones", () => {
    const zone = process.env.TZ;
    afterEach(() => {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    });

    it("uses the local day of a message", () => {
      process.env.TZ = "Asia/Amman";
      expect(localDay("2026-12-28T22:30:00.000Z")).toBe("2026-12-29");
      expect(contacts(sync(emptyDataset(), [omar], [message("a", "2026-12-28T22:30:00.000Z", true)]))[0]!.daysSinceContact).toBe(0);
      process.env.TZ = "America/New_York";
      expect(localDay("2026-12-29T03:00:00Z")).toBe("2026-12-28");
      expect([localDay("2026-12-29"), localDay("")]).toEqual(["2026-12-29", ""]);
    });
  });
});

describe("titles", () => {
  const seniority = (t: string) => classifySeniority(cleanPosition(t).clean).label;
  const fn = (t: string) => classifyFunction(cleanPosition(t).clean).label;

  it("does not mistake common English titles for company leaders", () => {
    expect(["Vice President of Sales", "Senior Vice President", "President"].map(seniority)).toEqual(["VP", "VP", "C-Level"]);
    expect(["Product Owner", "Senior Product Owner", "Founder & Product Owner", "Store Owner"].map(seniority)).toEqual(["Mid IC", "Senior IC", "Founder / Owner", "Founder / Owner"]);
    expect(seniority("Executive Assistant to the CEO")).toBe("Mid IC");
    expect(isRecruiter(cleanPosition("Hiring Manager").clean)).toBe(true);
  });

  it("reads Arabic seniority with or without the article and hamza", () => {
    expect(["المدير العام", "مدير عام", "رئيس تنفيذي", "الرئيس التنفيذي", "رئيس مجلس الادارة"].map(seniority)).toEqual(Array(5).fill("C-Level"));
    expect(["نائب المدير العام", "مدير الموارد البشرية", "مدير مشاريع", "معلم اول", "مطور"].map(seniority)).toEqual(["VP", "Manager", "Mid IC", "Senior IC", "Mid IC"]);
  });

  it("does not match an Arabic word inside a longer one", () => {
    expect(["موظف في مؤسسة خيرية", "موظف في مديرية التربية", "محلل مطالبات تأمين", "مهندس جداول"].map(seniority)).toEqual(Array(4).fill("Mid IC"));
    expect(seniority("مؤسس شركة ناشئة")).toBe("Founder / Owner");
    expect(fn("مطور تطبيقات")).toBe("Engineering & Software");
    expect(classifyIndustry("شركة تطبيقات الهاتف", "", "", {}).label).toBe("Unknown");
    expect(classifyIndustry("المركز الطبي", "", "", {}).label).toBe("Healthcare & Pharma");
  });

  it("reads Arabic functions with the article", () => {
    expect(["مدير الموارد البشرية", "أخصائي الأمن السيبراني", "محلل بيانات", "مدير تطوير الأعمال", "مهندس مدني", "العلاقات العامة"].map(fn))
      .toEqual(["HR & Recruiting", "Security", "Data & AI", "Sales & BD", "Civil & Architecture", "Marketing"]);
    expect(isRecruiter("مدير الموارد البشرية")).toBe(true);
  });
});

describe("headlines and names", () => {
  it("does not take a field of work for a company", () => {
    for (const headline of ["خبير في الأمن السيبراني", "مصمم في مجال الجرافيك", "خبرة 5 سنوات في التصميم"]) expect(splitHeadline(headline)).toEqual({ position: headline, company: "" });
    expect(splitHeadline("مهندس برمجيات في أرامكو")).toEqual({ position: "مهندس برمجيات", company: "أرامكو" });
    expect(splitHeadline("متخصص في التسويق في شركة زين")).toEqual({ position: "متخصص في التسويق", company: "شركة زين" });
    expect(splitHeadline("طالب في جامعة اليرموك").company).toBe("جامعة اليرموك");
  });

  it("reads a company after an attached @ or a capital At", () => {
    expect(splitHeadline("Software Engineer @Microsoft | ex-Google")).toEqual({ position: "Software Engineer | ex-Google", company: "Microsoft" });
    expect(splitHeadline("Manager At Zain").company).toBe("Zain");
    expect(splitHeadline("me@example.com").company).toBe("");
  });

  it("treats Arabic spelling variants as the same name", () => {
    expect(personKey("ساره مصطفي")).toBe(personKey("سارة مصطفى"));
    expect(personKey("محمـد أحمَد")).toBe(personKey("محمد احمد"));
    expect(personKey("سارة علي")).not.toBe(personKey("سار علي"));
  });

  it("knows Arabic words that are not an employer", () => {
    expect(["عمل حر", "باحث عن عمل", "مستقل"].map((c) => cleanCompany(c).kind)).toEqual(["freelance", "none", "company"]);
  });

  it("accepts the Arabic comma and counts tags in any letter case", () => {
    expect(asStringList("جافا، بايثون, SQL")).toEqual(["جافا", "بايثون", "SQL"]);
    const tagged = (tags: string[]) => ({ tracking: { ...newTracking(), tags } }) as Contact;
    expect(tagCounts([tagged(["Java"]), tagged(["java", "x"])])).toEqual([["Java", 2], ["x", 1]]);
  });
});
