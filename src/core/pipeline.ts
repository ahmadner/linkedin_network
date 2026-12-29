import { companyIndex } from "./companies";
import { classifyFunction, classifyIndustry, classifySeniority, isDecisionMaker, isRecruiter, SENIORITY_RANK, type Seniority } from "./classify";
import { contactSlugs } from "./conversations";
import { daysBetween, parseDate } from "./dates";
import { hasMessageData, HistoryIndex, contactedBefore, logEvents, outreachMode, trackingEvents } from "./history";
import { ARCHETYPE_LABEL, MessageBuilder, MODE_LABEL, pickArchetype, profileGaps } from "./messages";
import { prepareTargeting, scoreContact } from "./scoring";
import { manualDirections, type InboxOverride } from "./inbox";
import { cleanEmail, cleanPersonName, cleanPosition, cleanProfileUrl, countryFromSlug, currentCompany, greetingName, isWrongGuess, legacyCompanyKey, nameKey, personKey, profileKey } from "./text";
import type {
  AiClassification, AiMessage, Analysis, CompanyRow, Contact, Dataset, LogEntry, Profile, RawConnection, Tracking,
} from "./types";

export interface AnalysisInput {
  dataset: Dataset;
  profile: Profile;
  overrides: Record<string, string>;
  tracking: Record<string, Tracking>;
  log: LogEntry[];
  inbox?: Record<string, InboxOverride>;
  aiMessages: Record<string, AiMessage>;
  aiClassifications: Record<string, AiClassification>;
  savedIds?: Iterable<string>;
  today: string;
}

export const EMPTY_TRACKING: Readonly<Tracking> = { status: "Not started", dateSent: "", replied: "", nextStep: "", notes: "", tags: [] };

export function newTracking(): Tracking {
  return { ...EMPTY_TRACKING, tags: [] };
}

const MERGE_FIELDS = ["firstName", "lastName", "profileUrl", "email", "company", "position", "connectedOn"] as const;

const RESOLVED_BY: Record<string, (typeof MERGE_FIELDS)[number]> = {
  missing_company: "company",
  missing_position: "position",
  missing_profile_url: "profileUrl",
};

function isResolved(issue: string, r: RawConnection): boolean {
  const field = RESOLVED_BY[issue];
  return field !== undefined && r[field] !== "";
}

function statedCompany(r: RawConnection): string {
  return r.origin === "linkedin" && isWrongGuess(r.company) ? "" : r.company;
}

function completeness(r: RawConnection): number {
  return MERGE_FIELDS.reduce((n, f) => n + (r[f] ? 1 : 0), 0);
}

function nameId(r: RawConnection): string {
  const key = nameKey(cleanPersonName(r.firstName, r.lastName).full);
  return key ? `name:${key}|${legacyCompanyKey(r.company)}` : "";
}

export function contactKey(r: RawConnection): string {
  return profileKey(r.profileUrl) || nameId(r) || `row:${r.origin}:${r.sourceRow}`;
}

export interface PersonRecord {
  id: string;
  aliases: string[];
  record: RawConnection;
}

function mergeRecords(first: RawConnection, second: RawConnection): RawConnection {
  const [best, drop] = completeness(first) >= completeness(second) ? [first, second] : [second, first];
  const keep = { ...best, issues: [...best.issues] };
  for (const f of MERGE_FIELDS) if (!keep[f] && drop[f]) keep[f] = drop[f];
  if (!keep.companies && drop.companies) keep.companies = drop.companies;
  keep.issues = [...new Set([...keep.issues, ...drop.issues, "duplicate_merged"])].filter((i) => !isResolved(i, keep)).sort();
  return keep;
}

const hasVanityUrl = (p: PersonRecord): boolean => p.id.startsWith("slug:");

function connectedTogether(a: RawConnection, b: RawConnection): boolean {
  const [x, y] = [parseDate(a.connectedOn), parseDate(b.connectedOn)];
  return x !== null && y !== null && Math.abs(daysBetween(x, y)) <= 1;
}

function joinSamePerson(people: PersonRecord[]): PersonRecord[] {
  const byName = new Map<string, PersonRecord[]>();
  for (const p of people) {
    const key = personKey(`${p.record.firstName} ${p.record.lastName}`);
    if (!key) continue;
    const list = byName.get(key);
    if (list) list.push(p);
    else byName.set(key, [p]);
  }
  const joined = new Set<PersonRecord>();
  for (const list of byName.values()) {
    const linked = list.filter(hasVanityUrl);
    const unlinked = list.filter((p) => !hasVanityUrl(p));
    for (const p of unlinked) {
      const matches = linked.filter((q) => connectedTogether(p.record, q.record));
      const target = matches[0];
      if (!target || matches.length > 1 || unlinked.some((q) => q !== p && connectedTogether(q.record, target.record))) continue;
      const url = target.record.profileUrl;
      const ordered: [RawConnection, RawConnection] = p.record.origin === "linkedin" ? [p.record, target.record] : [target.record, p.record];
      target.record = { ...mergeRecords(...ordered), profileUrl: url };
      target.aliases.push(p.id);
      joined.add(p);
    }
  }
  return joined.size > 0 ? people.filter((p) => !joined.has(p)) : people;
}

export function dedupe(records: RawConnection[]): { records: PersonRecord[]; removed: number } {
  const ordered = [...records].sort((a, b) => (a.origin === b.origin ? 0 : a.origin === "linkedin" ? -1 : 1));
  const byKey = new Map<string, PersonRecord>();
  for (const rec of ordered) {
    const id = contactKey(rec);
    const existing = byKey.get(id);
    if (existing) existing.record = mergeRecords(existing.record, rec);
    else byKey.set(id, { id, aliases: [], record: rec });
  }
  const people = joinSamePerson([...byKey.values()]);
  return { records: people, removed: records.length - people.length };
}

function namePrefix(id: string): string {
  return id.slice(0, id.indexOf("|") + 1);
}

export function keepSavedIds(people: PersonRecord[], saved: ReadonlySet<string>): PersonRecord[] {
  const savedNames = new Map<string, string[]>();
  for (const id of saved) {
    if (!id.startsWith("name:")) continue;
    const list = savedNames.get(namePrefix(id));
    if (list) list.push(id);
    else savedNames.set(namePrefix(id), [id]);
  }
  const taken = new Set(people.map((p) => p.id));
  const sameName = new Map<string, number>();
  const named = people.map((p) => {
    const id = nameId(p.record);
    const prefix = namePrefix(id);
    sameName.set(prefix, (sameName.get(prefix) ?? 0) + 1);
    return { p, id, prefix };
  });
  const oldId = new Map<PersonRecord, string>();
  const byDate = [...named].sort((a, b) => (parseDate(a.p.record.connectedOn) ?? "9").localeCompare(parseDate(b.p.record.connectedOn) ?? "9") || a.p.id.localeCompare(b.p.id));
  for (const { p, id, prefix } of byDate) {
    if (saved.has(p.id)) continue;
    const old = savedNames.get(prefix) ?? [];
    const found = p.aliases.find((a) => saved.has(a))
      ?? (hasVanityUrl(p) ? undefined : old.find((x) => x === id && !taken.has(x)))
      ?? (sameName.get(prefix) === 1 ? old.find((x) => !taken.has(x)) : undefined);
    if (!found) continue;
    taken.add(found);
    oldId.set(p, found);
  }
  return people.map((p) => (oldId.has(p) ? { ...p, id: oldId.get(p)! } : p));
}

function photoOf(photos: Record<string, string>, ids: string[]): string {
  for (const id of ids) {
    const photo = photos[id.slice(id.indexOf(":") + 1)];
    if (photo) return photo;
  }
  return "";
}

function applyAiLabel<T extends string>(current: T, ai: string | undefined, allowed: (v: string) => boolean): { value: string; fromAi: boolean } {
  if (current === "Unknown" && ai && allowed(ai)) return { value: ai, fromAi: true };
  return { value: current, fromAi: false };
}

export function analyze(input: AnalysisInput): Analysis {
  const { dataset, profile, today } = input;
  const builder = new MessageBuilder(profile);
  const { records: people, removed } = dedupe(dataset.connections);
  const saved = new Set([...Object.keys(input.tracking), ...Object.keys(input.aiMessages), ...Object.keys(input.aiClassifications), ...(input.savedIds ?? [])]);
  const records = keepSavedIds(people, saved);
  const messageData = hasMessageData(dataset);
  const index = companyIndex(records.flatMap(({ record }) => [statedCompany(record), ...(record.companies ?? [])]));
  const prepared = prepareTargeting(profile.targeting, index.keyOf);
  const overrides = { ...input.overrides, ...Object.fromEntries(Object.entries(input.overrides).map(([name, label]) => [index.keyOf(name), label])) };

  const staged = records.map(({ id, aliases, record }) => {
    const name = cleanPersonName(record.firstName, record.lastName);
    const pos = cleanPosition(record.position);
    const co = currentCompany(statedCompany(record), record.companies, index.keyOf);
    const email = cleanEmail(record.email);
    const url = cleanProfileUrl(record.profileUrl);
    const ai = input.aiClassifications[id];

    const sen = classifySeniority(pos.clean);
    const fn = classifyFunction(pos.clean);
    let industry = classifyIndustry(co.clean, co.key, fn.label, overrides);
    if (co.kind !== "company") {
      industry = co.kind === "freelance" ? { label: "Freelance / Self-employed", evidence: "self-employed" } : { label: "Unknown", evidence: "no real employer in the source" };
    }
    const seniority = applyAiLabel(sen.label, ai?.seniority, (v) => v in SENIORITY_RANK);
    const func = applyAiLabel(fn.label, ai?.function, (v) => v !== "Unknown");
    const ind = applyAiLabel(industry.label, ai?.industry, (v) => v !== "Unknown");
    const rank = SENIORITY_RANK[seniority.value as Seniority] ?? 0;
    const recruiter = isRecruiter(pos.clean) || (func.fromAi && func.value === "HR & Recruiting");
    const connectedDate = parseDate(record.connectedOn);
    const companyClean = co.kind === "company" ? co.clean : "";

    return {
      id,
      photo: photoOf(dataset.photos, [contactKey(record), ...aliases]),
      name,
      pos,
      email,
      url,
      companyClean,
      companyRaw: co.raw,
      companies: co.names,
      companyKeys: co.keys,
      companyAliases: co.keys.flatMap(index.namesOf),
      headlineCompany: record.company,
      companyKey: co.kind === "company" ? co.key : "",
      seniority: seniority.value,
      rank,
      fn: func.value,
      allFunctions: fn.all,
      industry: ind.value,
      recruiter,
      connectedDate,
      aiClassified: seniority.fromAi || func.fromAi || ind.fromAi,
      evidence: `seniority[${seniority.fromAi ? "AI" : sen.evidence}]; function[${func.fromAi ? "AI" : fn.evidence}]; industry[${ind.fromAi ? "AI" : industry.evidence}]`,
      issues: co.raw ? record.issues.filter((i) => i !== "missing_company") : record.issues,
    };
  });

  const counts = new Map<string, number>();
  for (const c of staged) for (const key of c.companyKeys) counts.set(key, (counts.get(key) ?? 0) + 1);

  const historyIndex = new HistoryIndex(dataset, logEvents(input.log));
  const manual = manualDirections(dataset.messages, input.inbox ?? {}, contactSlugs(dataset));

  const contacts: Contact[] = staged.map((c) => {
    const tracking = input.tracking[c.id];
    const { history: tracked, matchedBy } = historyIndex.lookup(c.url.slug, c.name.full, tracking ? trackingEvents(c.url.slug, c.name.full, tracking) : []);
    const direction = (c.url.slug ? manual.get(c.url.slug) : undefined) ?? manual.get(personKey(c.name.full));
    const history = direction ? { ...tracked, lastDirection: direction } : tracked;
    const { mode, advice, adviceAr } = outreachMode(history, today, messageData);
    const days = history.lastContact ? daysBetween(history.lastContact, today) : null;
    const before = contactedBefore(history);
    const score = scoreContact({
      seniority: c.seniority,
      seniorityRank: c.rank,
      function: c.fn,
      allFunctions: c.allFunctions.slice(1),
      industry: c.industry,
      companies: c.companies,
      companyKeys: c.companyKeys,
      companyClean: c.companyClean,
      emailValid: c.email.valid,
      connectedDate: c.connectedDate,
      companyContactCount: counts.get(c.companyKey) ?? 0,
      isRecruiter: c.recruiter,
      mode,
      daysSinceContact: days,
    }, prepared, today);
    const archetype = pickArchetype({
      isRecruiter: c.recruiter,
      seniority: c.seniority,
      seniorityRank: c.rank,
      function: c.fn,
      targetFunctions: profile.targeting.target_functions,
    });
    const gName = greetingName(c.name.first, c.name.full);
    const messages = builder.build({
      greetingName: gName,
      theirRole: c.pos.primary || c.pos.clean,
      company: c.companyClean,
      industry: c.industry,
      function: c.fn,
      archetype,
      mode,
      daysSince: days,
    });
    const ai = input.aiMessages[c.id];
    return {
      ...messages,
      id: c.id,
      idx: 0,
      firstName: c.name.first,
      lastName: c.name.last,
      fullName: c.name.full,
      greetingName: gName,
      profileUrl: c.url.url,
      slug: c.url.slug,
      photo: c.photo,
      email: c.email.email,
      emailValid: c.email.valid,
      companyClean: c.companyClean,
      companyRaw: c.companyRaw,
      companies: c.companies,
      companyKeys: c.companyKeys,
      companyAliases: c.companyAliases,
      headlineCompany: c.headlineCompany,
      companyKey: c.companyKey,
      industry: c.industry,
      positionClean: c.pos.clean,
      positionPrimary: c.pos.primary,
      seniority: c.seniority,
      seniorityRank: c.rank,
      function: c.fn,
      isRecruiter: c.recruiter,
      isDecisionMaker: isDecisionMaker(c.rank),
      connectedDate: c.connectedDate,
      yearsConnected: c.connectedDate ? Math.round((daysBetween(c.connectedDate, today) / 365.25) * 10) / 10 : null,
      country: countryFromSlug(c.url.slug),
      evidence: c.evidence,
      issues: c.issues,
      companyContactCount: counts.get(c.companyKey) ?? 0,
      history,
      contactedBefore: before,
      contactedBeforeText: before ? "Yes" : messageData ? "No - first contact" : "Unknown - no message data",
      historyMatch: matchedBy,
      daysSinceContact: days,
      outreachAdvice: advice,
      outreachAdviceAr: adviceAr,
      mode,
      modeLabel: MODE_LABEL[mode],
      archetype,
      archetypeLabel: ARCHETYPE_LABEL[archetype],
      score: score.score,
      bucket: score.bucket,
      fitBucket: score.fitBucket,
      scoreBreakdown: score.breakdown,
      tracking: tracking ?? newTracking(),
      ai: ai && ai.mode === mode ? ai : null,
      aiClassified: c.aiClassified,
    };
  });

  contacts.sort((a, b) => b.score - a.score || (a.companyClean || "￿").localeCompare(b.companyClean || "￿") || a.fullName.localeCompare(b.fullName));
  contacts.forEach((c, i) => (c.idx = i + 1));

  const meta = dataset.importMeta;
  return {
    contacts,
    companies: aggregateCompanies(contacts, (name, key) => classifyIndustry(name, key, "", overrides).label, index.namesOf),
    profileGaps: profileGaps(profile),
    quality: {
      sources: [meta.exportLabel, dataset.sync.lastSyncAt ? `LinkedIn sync ${dataset.sync.lastSyncAt}` : ""].filter(Boolean),
      headerFound: meta.headerFound,
      warnings: meta.warnings,
      rowsInFile: dataset.connections.length,
      skippedRows: meta.skippedRows,
      duplicatesRemoved: removed,
      historyFound: meta.filesFound,
      historyMissing: meta.filesMissing,
      ownerName: dataset.owner.name,
      identityMethod: dataset.owner.identityMethod,
      messagesTotal: dataset.messages.length,
      invitationsTotal: dataset.invitations.length,
      logTotal: input.log.length,
      trackedTotal: contacts.filter((c) => c.tracking.status !== EMPTY_TRACKING.status || c.tracking.notes || c.tracking.tags.length > 0).length,
    },
  };
}

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

export function aggregateCompanies(contacts: Contact[], industryOf: (name: string, key: string) => string, aliasesOf: (key: string) => string[]): CompanyRow[] {
  const groups = new Map<string, Contact[]>();
  for (const c of contacts) {
    for (const key of c.companyKeys) {
      const list = groups.get(key);
      if (list) list.push(c);
      else groups.set(key, [c]);
    }
  }
  const rows: CompanyRow[] = [];
  for (const [key, members] of groups) {
    const top = [...members].sort((a, b) => b.seniorityRank - a.seniorityRank || b.score - a.score)[0]!;
    const fnCounts = new Map<string, number>();
    for (const m of members) fnCounts.set(m.function, (fnCounts.get(m.function) ?? 0) + 1);
    const name = mostCommon(members.map((m) => m.companies[m.companyKeys.indexOf(key)]!));
    const mainly = members.filter((m) => m.companyKey === key);
    rows.push({
      key,
      name,
      aliases: aliasesOf(key),
      industry: mostCommon(mainly.map((m) => m.industry).filter((i) => i !== "Unknown")) || industryOf(name, key),
      count: members.length,
      bestScore: Math.max(...members.map((m) => m.score)),
      avgScore: Math.round((members.reduce((s, m) => s + m.score, 0) / members.length) * 10) / 10,
      topSeniority: top.seniority,
      topContact: top.fullName,
      topRole: top.positionPrimary || top.positionClean,
      hasRecruiter: members.some((m) => m.isRecruiter),
      decisionMakers: members.filter((m) => m.isDecisionMaker).length,
      functions: [...fnCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([f, n]) => `${f} (${n})`).join(", "),
      emails: members.filter((m) => m.emailValid).length,
    });
  }
  return rows.sort((a, b) => b.bestScore - a.bestScore || b.count - a.count || a.name.localeCompare(b.name));
}
