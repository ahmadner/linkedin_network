import { stripJunk } from "./text";
import type { Contact } from "./types";

const SEPARATORS = /[\s|•·,،;؛/\\()[\]{}"'’«»&._–—-]+/;

export function searchKey(value: string): string {
  return stripJunk(value)
    .normalize("NFKD")
    .replace(/[\p{M}ـ]/gu, "")
    .toLowerCase()
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

export function searchTerms(query: string): string[] {
  return searchKey(query).split(SEPARATORS).filter(Boolean);
}

export function searchMatcher(query: string): (...fields: string[]) => boolean {
  const terms = searchTerms(query);
  return (...fields) => terms.length === 0 || matchesTerms(searchKey(fields.join("\n")), terms);
}

export function matchesTerms(text: string, terms: string[]): boolean {
  return terms.every((t) => text.includes(t));
}

const contactKeys = new WeakMap<Contact, string>();

function contactKey(c: Contact): string {
  const cached = contactKeys.get(c);
  if (cached !== undefined) return cached;
  const key = searchKey([c.fullName, c.headlineCompany, ...c.companies, c.positionClean].join("\n"));
  contactKeys.set(c, key);
  return key;
}

export function contactMatches(c: Contact, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const own = contactKey(c);
  if (matchesTerms(own, terms)) return true;
  if (!c.tracking.notes && c.tracking.tags.length === 0) return false;
  return matchesTerms(`${own}\n${searchKey([c.tracking.notes, ...c.tracking.tags].join("\n"))}`, terms);
}
