import { describe, expect, it } from "vitest";
import { companiesUrl, parseConnections, parseCurrentCompanies } from "../extension/src/linkedin";
import { companyTargets, sanitizeSince } from "../extension/src/options";
import type { CollectedConnection } from "../extension/src/protocol";
import { companyIndex } from "../src/core/companies";
import { emptyDataset, knownCompanies, mergeSync, needsCompanies, sanitizeSyncPayload } from "../src/core/dataset";
import { networkGaps } from "../src/core/opportunities";
import { analyze, contactKey } from "../src/core/pipeline";
import { defaultProfile } from "../src/core/profile";
import { contactMatches, rankCompanies, searchMatcher, searchTerms } from "../src/core/search";
import { cleanCompany, companyKey, currentCompany } from "../src/core/text";
import type { Contact, Dataset } from "../src/core/types";
import { emptyState, exportStateZip, readStateZip } from "../src/io/state";

const LINA = "ACoAAA1111111111111111";
const OMAR = "ACoAAB2222222222222222";
const MOSTAQL = "Mostaql.com | مستقل";

function profile(id: string, groups: Array<{ company: string; ended?: boolean }>): object[] {
  const urn = `urn:li:fsd_profile:${id}`;
  return [
    { entityUrn: urn, publicIdentifier: id.slice(-4), "*profilePositionGroups": `groups:${id}` },
    { entityUrn: `groups:${id}`, "*elements": groups.map((_, i) => `group:${id}:${i}`) },
    ...groups.flatMap((g, i) => [
      { entityUrn: `group:${id}:${i}`, companyName: g.company, "*profilePositionInPositionGroup": `positions:${id}:${i}` },
      { entityUrn: `positions:${id}:${i}`, "*elements": [`position:${id}:${i}`] },
      { entityUrn: `position:${id}:${i}`, companyName: g.company, title: "Designer", dateRange: { start: { year: 2020 }, ...(g.ended ? { end: { year: 2022 } } : {}) } },
    ]),
  ];
}

interface Person { slug: string; headline: string; connectedAt?: string; companies?: string[] }

function sync(dataset: Dataset, people: Person[]): Dataset {
  return mergeSync(dataset, sanitizeSyncPayload({
    collectedAt: "2026-12-29T10:00:00Z",
    owner: { name: "Me", slug: "me" },
    messages: [],
    connections: people.map((p) => ({ firstName: p.slug, lastName: "Test", photo: "", connectedAt: "2026-12-01", ...p })),
  }));
}

function analyzed(dataset: Dataset) {
  return analyze({ dataset, profile: defaultProfile(), overrides: {}, tracking: {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-12-29" });
}

const contacts = (dataset: Dataset) => analyzed(dataset).contacts;

const search = (dataset: Dataset, query: string): string[] => contacts(dataset).filter((c) => contactMatches(c, searchTerms(query))).map((c) => c.slug).sort();

describe("reading current companies", () => {
  it("keeps every running job and skips finished ones", () => {
    const found = parseCurrentCompanies({ included: [
      ...profile(LINA, [{ company: "Acme" }, { company: MOSTAQL }, { company: "Old Co", ended: true }]),
      ...profile(OMAR, []),
      { entityUrn: "urn:li:fsd_profile:ACoAAC3333333333333333", publicIdentifier: "no-history" },
    ] });
    expect([...found]).toEqual(expect.arrayContaining([[LINA, ["Acme", MOSTAQL]], [OMAR, []]]));
    expect(found.size).toBe(2);
  });

  it("asks for several profiles in one request", () => {
    expect(companiesUrl([LINA, OMAR])).toContain(`ids=List(urn%3Ali%3Afsd_profile%3A${LINA},urn%3Ali%3Afsd_profile%3A${OMAR})`);
  });

  it("keeps the member id that the request needs", () => {
    const json = { included: [{ entityUrn: "c", createdAt: 1, connectedMember: `urn:li:fsd_profile:${LINA}` }, { entityUrn: `urn:li:fsd_profile:${LINA}`, publicIdentifier: "lina", firstName: "Lina", lastName: "H" }] };
    expect(parseConnections(json)[0]!.memberId).toBe(LINA);
  });

  it("reads everyone once, then only new people", () => {
    const person = (slug: string, connectedAt: string, memberId = LINA): CollectedConnection => ({ slug, connectedAt, memberId, firstName: "", lastName: "", headline: "", photo: "" });
    const list = [person("new", "2026-12-29"), person("أحمد", "2026-12-29"), person("old", "2026-01-01"), person("no-id", "2026-12-29", "")];
    const slugs = (companies?: { all: boolean; known: string[] }): string[] =>
      companyTargets(list, sanitizeSince({ newestConnectionAt: "2026-12-29", newestMessageAt: "", ...(companies ? { companies } : {}) })).map((c) => c.slug);
    expect(slugs({ all: true, known: [] })).toEqual(["new", "أحمد", "old"]);
    expect(slugs({ all: false, known: [encodeURIComponent("أحمد").toLowerCase()] })).toEqual(["new"]);
    expect(slugs()).toEqual([]);
  });

  it("schedules the full read once, with a daily retry and a monthly refresh", () => {
    const now = Date.parse("2026-12-29T12:00:00Z");
    const { sync: state } = emptyDataset();
    expect(needsCompanies(state, true, now)).toBe(true);
    expect(needsCompanies({ ...state, companiesTriedAt: "2026-12-29T11:00:00Z" }, true, now)).toBe(false);
    expect(needsCompanies({ ...state, companiesTriedAt: "2026-12-29T11:00:00Z" }, false, now)).toBe(true);
    expect(needsCompanies({ ...state, companiesAt: "2026-12-20T00:00:00Z" }, false, now)).toBe(false);
    expect(needsCompanies({ ...state, companiesAt: "2026-11-20T00:00:00Z" }, true, now)).toBe(true);
  });
});

describe("companies in the saved data", () => {
  it("survive a later sync that did not read them, and a save and load", () => {
    const first = sync(emptyDataset(), [{ slug: "lina", headline: "Designer", companies: [MOSTAQL] }]);
    const second = sync(first, [{ slug: "lina", headline: "Senior Designer" }, { slug: "omar", headline: "Dev" }]);
    expect(second.connections.map((c) => c.companies)).toEqual([[MOSTAQL], undefined]);
    expect(knownCompanies(second.connections)).toEqual(["lina"]);
    second.sync.companiesAt = "2026-12-29T10:00:00Z";
    const loaded = readStateZip(exportStateZip({ ...emptyState(), dataset: second })).state.dataset;
    expect(loaded.connections).toEqual(second.connections);
    expect(loaded.sync).toEqual(second.sync);
  });

  it("prefer the listed job over a wrong guess from the headline", () => {
    expect(currentCompany("مجال الجرافيك", [MOSTAQL]).clean).toBe(MOSTAQL);
    expect(currentCompany("Optimiza", ["Acme", "Optimiza Solutions"]).names).toEqual(["Optimiza Solutions", "Acme"]);
    expect(currentCompany("Optimiza")).toMatchObject({ clean: "Optimiza", names: ["Optimiza"] });
    expect(currentCompany("", ["Freelance"]).kind).toBe("freelance");
  });
});

describe("contact search", () => {
  const dataset = sync(emptyDataset(), [
    { slug: "main", headline: "مصمم جرافيك", companies: [MOSTAQL] },
    { slug: "second", headline: "Developer at Acme", companies: ["Acme", MOSTAQL] },
    { slug: "headline", headline: "𝗗𝗶𝗴𝗶𝘁𝗮𝗹 Marketer at Mostaql" },
    { slug: "other", headline: "Developer", companies: ["Khamsat"] },
  ]);

  it("finds everyone in a company, by either name", () => {
    expect(search(dataset, "mostaql")).toEqual(["headline", "main", "second"]);
    expect(search(dataset, " MOSTAQL ")).toEqual(["headline", "main", "second"]);
    expect(search(dataset, "مستقل")).toEqual(["headline", "main", "second"]);
    expect(search(dataset, MOSTAQL)).toEqual(["headline", "main", "second"]);
    expect(contacts(dataset).find((c) => c.slug === "main")!.companyClean).toBe(MOSTAQL);
  });

  it("accepts words from different fields and styled letters", () => {
    expect(search(dataset, "mostaql developer")).toEqual(["second"]);
    expect(search(dataset, "digital")).toEqual(["headline"]);
  });

  it("ignores Arabic spelling variants", () => {
    expect(searchMatcher("شركه الاردن للبرمجة")("شركة الأُردن للبرمجـة")).toBe(true);
  });

  it("ignores punctuation in the query", () => {
    expect(searchMatcher("an-najah")("An Najah National University")).toBe(true);
    expect(searchMatcher("mostaql.com")(MOSTAQL)).toBe(true);
  });
});

describe("companies page", () => {
  const { contacts: people, companies } = analyzed(sync(emptyDataset(), [
    { slug: "main", headline: "مصمم جرافيك", companies: [MOSTAQL] },
    { slug: "second", headline: "Developer at Acme", companies: ["Acme", MOSTAQL, "Jawwal Telecom"] },
    { slug: "guess", headline: "مصمم في مجال الجرافيك", companies: [MOSTAQL] },
    { slug: "plain", headline: "Dev at Acme Inc." },
  ]));

  it("lists every current company with everyone who works there", () => {
    expect(Object.fromEntries(companies.map((r) => [r.name, r.count]))).toEqual({ [MOSTAQL]: 3, Acme: 2, "Jawwal Telecom": 1 });
  });

  it("counts the same people that the contacts page shows for a company", () => {
    for (const r of companies) expect(people.filter((c) => c.companyKeys.includes(r.key))).toHaveLength(r.count);
  });

  it("gives a second job its own industry, not the main one", () => {
    expect(companies.find((r) => r.name === "Jawwal Telecom")!.industry).toBe("Telecom");
  });
});

describe("one company under several names", () => {
  const same = (...names: string[]): boolean => {
    const { keyOf } = companyIndex(names);
    return new Set(names.map(keyOf)).size === 1;
  };

  it("joins spelling, punctuation, domain and legal form variants", () => {
    expect(same("An-Najah National University", "An Najah National University", "AnNajah National University")).toBe(true);
    expect(same("Coca-Cola", "Coca Cola", "The Coca-Cola Company")).toBe(true);
    expect(same("Booking.com", "Booking", "www.booking.com")).toBe(true);
    expect(same("Nestlé", "Nestle S.A.")).toBe(true);
    expect(same("Johnson & Johnson", "Johnson and Johnson")).toBe(true);
    expect(same("I.B.M.", "IBM")).toBe(true);
    expect(same("شركة الأمل للتجارة", "الامل للتجاره", "شركة الأمل للتجارة ذ.م.م")).toBe(true);
  });

  it("joins Arabic and English names", () => {
    expect(same("Mostaql.com | مستقل", "Mostaql", "مستقل")).toBe(true);
    expect(same("Orange Jordan", "اورانج")).toBe(false);
    expect(same("Orange", "أورانج")).toBe(true);
    expect(same("Bank al Etihad | بنك الاتحاد", "Bank al Etihad", "بنك الاتحاد")).toBe(true);
    expect(same("بنك الاتحاد (Bank al Etihad)", "بنك الإتحاد")).toBe(true);
  });

  it("keeps different companies apart", () => {
    expect(same("3M", "M")).toBe(false);
    expect(same("Studio 54", "Studio 55")).toBe(false);
    expect(same("Alpha | حلول تقنية", "Beta | حلول تقنية")).toBe(false);
    expect(same("Acme", "Acme Labs")).toBe(false);
    expect(same("Alpha - Digital Agency", "Alpha")).toBe(false);
  });

  it("gives the same keys when it is built again from its own names", () => {
    const names = ["Bank al Etihad | بنك الاتحاد", "بنك الاتحاد", "Mostaql", "An-Najah", "AnNajah", "Mostaql Platform | مستقل", "أرامكس", "Zain Jordan"];
    const index = companyIndex(names);
    const again = companyIndex(names.flatMap((n) => index.namesOf(index.keyOf(n))));
    expect(names.map(again.keyOf)).toEqual(names.map(index.keyOf));
  });

  it("knows names in other alphabets and Arabic words for no company", () => {
    expect(cleanCompany("株式会社日立").kind).toBe("company");
    expect(cleanCompany("عمل حر").kind).toBe("freelance");
    expect(cleanCompany("باحث عن عمل").kind).toBe("none");
    expect(cleanCompany("🚀").kind).toBe("none");
    expect(cleanCompany("Freelancer.com").kind).toBe("company");
    expect(companyKey("7-Eleven")).toBe("7 eleven");
  });

  it("does not take a short name inside another word for the same company", () => {
    expect(currentCompany("IT", ["Digital House", "IT Group"]).clean).toBe("IT Group");
  });

  it("keeps the id of people without a profile link", () => {
    const record = { firstName: "Lina", lastName: "H", profileUrl: "", email: "", company: "Coca-Cola Co.", position: "", connectedOn: "", origin: "export" as const, sourceRow: 1, issues: [] };
    expect(contactKey(record)).toBe("name:linah|cocacola");
  });

  it("applies corrections and target companies written in the other language", () => {
    const dataset = sync(emptyDataset(), [{ slug: "a", headline: "Dev", companies: ["Bank al Etihad | بنك الاتحاد"] }]);
    const profile = { ...defaultProfile() };
    profile.targeting = { ...profile.targeting, target_companies: ["بنك الإتحاد"], target_industries: [], target_functions: [] };
    const { contacts: people } = analyze({ dataset, profile, overrides: { "بنك الاتحاد": "Telecom" }, tracking: {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-12-29" });
    expect(people[0]!.industry).toBe("Telecom");
    expect(people[0]!.scoreBreakdown).toContain("target company");
    expect(networkGaps(people, profile)[0]!.contacts).toBe(1);
  });

  it("does not list a field or a city from the headline as a company", () => {
    const { companies } = analyzed(sync(emptyDataset(), [
      { slug: "a", headline: "مصمم في مجال الجرافيك" }, { slug: "b", headline: "خبير في التسويق الرقمي" },
      { slug: "c", headline: "مهندس في الأردن" }, { slug: "d", headline: "مهندس في شركة الأمل" },
    ]));
    expect(companies.map((r) => r.name)).toEqual(["شركة الأمل"]);
  });
});

describe("companies page search", () => {
  const { contacts: people, companies } = analyzed(sync(emptyDataset(), [
    { slug: "zain-ali", headline: "CEO | Recruiter", companies: ["Acme"] },
    { slug: "omar", headline: "Dev", companies: ["Zain"] },
    { slug: "khalil", headline: "Dev", companies: ["Acme"] },
  ]));
  const members = new Map<string, Contact[]>();
  for (const c of people) for (const key of c.companyKeys) members.set(key, [...(members.get(key) ?? []), c]);
  const find = (query: string) => rankCompanies(companies, members, searchTerms(query)).map((hit) => [hit.row.name, hit.person?.slug ?? ""]);

  it("puts the company itself before companies where a person has that name", () => {
    expect(find("zain")).toEqual([["Zain", ""], ["Acme", "zain-ali"]]);
  });

  it("never mixes names of two people, and shows the person that was found", () => {
    expect(find("zain khalil")).toEqual([]);
    expect(find("acme khalil")).toEqual([["Acme", "khalil"]]);
  });

  it("finds companies by Arabic name or sector", () => {
    expect(find("زين")).toEqual([["Zain", ""]]);
    expect(find("اتصالات")).toEqual([["Zain", ""]]);
  });
});

describe("search spelling", () => {
  const cases: Array<[string, string]> = [
    ["عبدالله", "عبد الله"], ["عبد الله", "عبدالله"], ["ابوبكر", "أبو بكر"], ["بها", "بهاء"], ["2026", "٢٠٢٦"], ["علی", "علي"],
    ["annajah", "An-Najah"], ["mcdonalds", "McDonald's"], ["@acme", "Acme"], ["#مهم", "مهم"], ["josé", "Jose"], ["jose", "José"],
  ];
  it.each(cases)("%s finds %s", (query, text) => {
    expect(searchMatcher(query)(text)).toBe(true);
  });

  it("does not join separate words or fields", () => {
    expect(searchMatcher("lina")("Ali", "Nabil")).toBe(false);
    expect(searchMatcher("c#")("Clean code")).toBe(false);
  });
});
