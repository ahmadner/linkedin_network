import { describe, expect, it } from "vitest";
import { companiesUrl, parseConnections, parseCurrentCompanies } from "../extension/src/linkedin";
import { companyTargets, sanitizeSince } from "../extension/src/options";
import type { CollectedConnection } from "../extension/src/protocol";
import { emptyDataset, knownCompanies, mergeSync, needsCompanies, sanitizeSyncPayload } from "../src/core/dataset";
import { analyze } from "../src/core/pipeline";
import { defaultProfile } from "../src/core/profile";
import { contactMatches, searchMatcher, searchTerms } from "../src/core/search";
import { currentCompany } from "../src/core/text";
import type { Dataset } from "../src/core/types";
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
    expect(search(dataset, "مستقل")).toEqual(["main", "second"]);
    expect(search(dataset, MOSTAQL)).toEqual(["main", "second"]);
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
