import { INDUSTRY_WORDS_AR } from "./companies";
import type { Conversation } from "./inbox";
import { foldText } from "./text";
import type { CompanyRow, Contact } from "./types";

const SEPARATORS = /[\s|•·,،;؛:!?؟*=~`@/\\()[\]{}"'’«»&._–—-]+/;
const INNER_MARKS = /(?<=[\p{L}\p{N}])['’`._-](?=[\p{L}\p{N}])/gu;

export function searchKey(value: string): string {
  const folded = foldText(value);
  const joined = folded.replace(INNER_MARKS, "");
  return joined === folded ? folded : `${folded}\n${joined}`;
}

export function searchTerms(query: string): string[] {
  const terms = foldText(query).split(SEPARATORS).map((t) => t.replace(/^#+/, "")).filter(Boolean);
  const raw = query.trim().toLowerCase();
  return terms.length === 0 && raw ? [raw] : terms;
}

export function matchesTerms(text: string, terms: string[]): boolean {
  return terms.every((t) => text.includes(t));
}

export function searchMatcher(query: string): (...fields: string[]) => boolean {
  const terms = searchTerms(query);
  return (...fields) => terms.length === 0 || matchesTerms(searchKey(fields.join("\n")), terms);
}

function memo<K extends object, V>(read: (item: K) => V): (item: K) => V {
  const known = new WeakMap<K, V>();
  return (item) => {
    const cached = known.get(item);
    if (cached !== undefined) return cached;
    const value = read(item);
    known.set(item, value);
    return value;
  };
}

const contactKey = memo((c: Contact) => searchKey([c.fullName, c.headlineCompany, ...c.companies, ...c.companyAliases, c.positionClean].join("\n")));
const personName = memo((c: Contact) => searchKey(c.fullName));
const companyNames = memo((r: CompanyRow) => searchKey([r.name, ...r.aliases].join("\n")));
const companyIndustry = memo((r: CompanyRow) => searchKey(`${r.industry}\n${INDUSTRY_WORDS_AR[r.industry] ?? ""}`));
const conversationTexts = memo((c: Conversation) => ({
  names: searchKey(c.people.map((p) => p.name).join("\n")),
  messages: c.items.map((i) => searchKey(i.message.content)),
}));

export function contactMatches(c: Contact, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const own = contactKey(c);
  if (matchesTerms(own, terms)) return true;
  if (!c.tracking.notes && c.tracking.tags.length === 0) return false;
  return matchesTerms(`${own}\n${searchKey([c.tracking.notes, ...c.tracking.tags].join("\n"))}`, terms);
}

export function conversationMatches(c: Conversation, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const { names, messages } = conversationTexts(c);
  const rest = terms.filter((t) => !names.includes(t));
  return rest.length === 0 || messages.some((m) => matchesTerms(m, rest));
}

export interface CompanyHit {
  row: CompanyRow;
  person: Contact | null;
}

export function rankCompanies(rows: CompanyRow[], members: Map<string, Contact[]>, terms: string[]): CompanyHit[] {
  if (terms.length === 0) return rows.map((row) => ({ row, person: null }));
  const byName: CompanyHit[] = [];
  const byIndustry: CompanyHit[] = [];
  const byPerson: CompanyHit[] = [];
  for (const row of rows) {
    const rest = terms.filter((t) => !companyNames(row).includes(t));
    if (rest.length === 0) {
      byName.push({ row, person: null });
      continue;
    }
    const left = rest.filter((t) => !companyIndustry(row).includes(t));
    if (left.length === 0) {
      byIndustry.push({ row, person: null });
      continue;
    }
    const person = members.get(row.key)?.find((c) => matchesTerms(personName(c), left));
    if (person) byPerson.push({ row, person });
  }
  return [...byName, ...byIndustry, ...byPerson];
}
