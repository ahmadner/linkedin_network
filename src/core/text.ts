import { memoize } from "./memo";

const EMOJI_RE = /[\p{Extended_Pictographic}\p{Regional_Indicator}\u{FE00}-\u{FE0F}\u{20E3}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}]+/gu;
const ZERO_WIDTH_RE = /[​-‏‪-‮⁦-⁩﻿]/g;
const HASHTAG_RE = /#[\p{L}\p{N}_]+/gu;

const CREDENTIALS = new Set([
  "phd", "ph.d", "dr", "mba", "msc", "m.sc", "bsc", "b.sc", "ma", "ba", "md", "pmp", "cpa",
  "cfa", "cissp", "ccna", "ccnp", "cka", "cisa", "cism", "pmi-acp", "csm", "psm", "psm1",
  "safe", "itil", "six", "sigma", "aws", "azure", "gcp", "scrum", "master", "oca", "ocp",
  "mcse", "mct", "mvp", "ceh", "comptia", "sa", "saa", "eit", "pe", "llm", "jd",
]);

const PRONOUN_RE = /\s*[([]\s*(he|him|his|she|her|hers|they|them|theirs)(\s*\/\s*\w+){0,2}\s*[)\]]/gi;

const BANNER_RE = new RegExp(
  "(?:#?\\s*)(open[\\s_-]?to[\\s_-]?work|opentowork|hiring(?!\\s+manager)|we'?re hiring|actively looking|" +
    "open for opportunities|open to opportunities|looking for (?:a )?(?:new )?(?:job|opportunit\\w*)|availablefor\\w*)",
  "gi",
);

const LEGACY_SUFFIXES = [
  "incorporated", "corporation", "limited", "holdings", "holding", "inc", "corp", "co", "llc",
  "l.l.c", "ltd", "plc", "gmbh", "ag", "sa", "s.a", "sas", "sarl", "s.a.r.l", "bv", "b.v", "nv",
  "n.v", "oy", "ab", "as", "aps", "pty", "pvt", "private", "llp", "lp", "pllc", "wll", "w.l.l",
  "fzc", "fze", "fz-llc", "fz llc", "jsc", "ojsc", "pjsc", "psc", "spa", "s.p.a", "srl", "s.r.l",
  "kk", "k.k", "ou", "doo", "sp z o o", "sp. z o.o", "ug", "kg", "e.v", "trust", "group",
].sort((a, b) => b.length - a.length);

const COMPANY_SUFFIXES = new Set([
  "incorporated", "corporation", "limited", "holdings", "holding", "inc", "corp", "co", "company", "llc", "ltd", "plc",
  "gmbh", "ag", "sa", "sas", "sarl", "bv", "nv", "oy", "ab", "as", "aps", "pty", "pvt", "private", "llp", "lp", "pllc",
  "wll", "fzc", "fze", "jsc", "ojsc", "pjsc", "psc", "psjc", "spa", "srl", "kk", "ou", "doo", "ug", "kg", "ev", "trust", "group",
  "ذمم", "شمم", "شمل", "معم", "محدوده", "المحدوده",
]);
const COMPANY_PREFIXES = new Set(["the", "شركه", "مجموعه"]);
const DOMAIN_RE = /(?<=[\p{L}\p{N}]{2})\.(?:com|net|org|io|ai|app|me|jo|ae|sa)(?:\.[a-z]{2})?(?![\p{L}\p{N}])/gu;
const ACRONYM_RE = /(?<![\p{L}\p{N}])(?:\p{L}\.)+\p{L}?(?![\p{L}\p{N}])/gu;

const ARABIC_FREELANCE = new Set([
  "عمل حر", "العمل الحر", "اعمال حره", "الاعمال الحره", "عمل خاص", "لحسابي الخاص", "فريلانسر", "فري لانسر", "فريلانس", "صاحب عمل حر",
]);
const ARABIC_NOT_A_COMPANY = new Set([
  "لا يوجد", "بدون", "غير محدد", "بدون عمل", "باحث عن عمل", "باحثه عن عمل", "ابحث عن عمل", "عاطل عن العمل", "طالب", "طالبه", "متقاعد", "متقاعده", "المنزل",
]);

const FIELD_GUESS_RE = /^(?:ال)?(?:مجال|مجالات|تخصص|قطاع|قسم|اداره|تطوير|تصميم|تحليل|برمجه|تسويق|مبيعات|محاسبه|هندسه|كتابه|ترجمه|تدريس|تدريب|صناعه|ذكاء الاصطناعي|امن السيبراني|موارد البشريه|تجاره الالكترونيه|علاقات العامه|خدمه العملاء|جرافيك|مونتاج)(?:\s|$)/;
const NOT_EMPLOYER_GUESSES = new Set([
  "heart", "scale", "work", "home", "night", "large",
  "الاردن", "عمان", "اربد", "الزرقاء", "السعوديه", "المملكه العربيه السعوديه", "الرياض", "جده", "الدمام", "الامارات", "دبي", "ابوظبي",
  "الشارقه", "قطر", "الدوحه", "الكويت", "البحرين", "سلطنه عمان", "مسقط", "مصر", "القاهره", "الاسكندريه", "فلسطين", "غزه", "رام الله", "القدس",
  "نابلس", "الخليل", "لبنان", "بيروت", "سوريا", "دمشق", "حلب", "العراق", "بغداد", "اليمن", "صنعاء", "ليبيا", "تونس", "الجزائر", "المغرب",
  "السودان", "تركيا", "اسطنبول", "المانيا",
].map(foldText));

const NOT_A_COMPANY = new Set([
  "", "n/a", "na", "none", "nil", "self", "self employed", "selfemployed", "freelance",
  "freelancer", "independent", "independent contractor", "unemployed", "student",
  "looking for a job", "open to work", "retired", "home", "various", "confidential", "private",
  "stealth", "stealth startup", "tbd", "no company", "not applicable",
]);

const FREELANCE_MARKERS = new Set([
  "self", "self employed", "selfemployed", "freelance", "freelancer", "independent",
  "independent contractor", "own business", "freelancing", "freelance work", "self employment", "selfemployment",
]);

const EMAIL_RE = /^[^@\s]+@(?:[^@\s.]+\.)+[A-Za-z]{2,}$/;
const PROFILE_RE = /linkedin\.com\/(?:in|pub)\/([^/?#\s"'<>]+)/i;
const TITLE_SPLIT_RE = /\s*(?:\||•|·|∙|●|–{2,}|\/\/|؍)\s*/;
const ARABIC_ORG = "(?:ال)?(?:شركة|جامعة|مؤسسة|بنك|مصرف|معهد|كلية|مدرسة|أكاديمية|وزارة|هيئة|مستشفى|مركز|مجموعة|بلدية|جمعية)";
const ARABIC_FIELD =
  "خبير|خبيرة|متخصص|متخصصة|مختص|مختصة|أخصائي|أخصائية|اخصائي|اخصائية|مهتم|مهتمة|شغوف|شغوفة|باحث|باحثة|طالب|طالبة|خريج|خريجة|محترف|محترفة|" +
  "خبرة|سنة|سنوات|سنين|أعوام|ماجستير|بكالوريوس|دكتوراه|دبلوم";
const AT_SPLIT_RE = new RegExp(
  `\\s+@\\s*|\\s+(?:[Aa][Tt]|عند|لدى)\\s+|\\s+في\\s+(?=${ARABIC_ORG})|(?<!(?:^|\\s)(?:${ARABIC_FIELD}))\\s+في\\s+(?!(?:مجال|مجالات|قطاع|عالم|تخصص)\\s)`,
);

export type CompanyKind = "company" | "freelance" | "none";

export interface CleanName {
  first: string;
  last: string;
  full: string;
}

export interface CleanCompany {
  clean: string;
  key: string;
  kind: CompanyKind;
}

export function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function stripChars(value: string, chars: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && chars.includes(value.charAt(start))) start += 1;
  while (end > start && chars.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(start, end);
}

export function stripJunk(value: string): string {
  const text = (value || "").normalize("NFKC").replace(ZERO_WIDTH_RE, "").replace(EMOJI_RE, " ");
  return collapseSpaces(text);
}

export function foldText(value: string): string {
  return stripJunk(value)
    .normalize("NFKD")
    .replace(/[\p{M}ـء]/gu, "")
    .toLowerCase()
    .replace(/[ىی]/g, "ي")
    .replace(/[ةۀەہ]/g, "ه")
    .replace(/ک/g, "ك")
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    .replace(/(?<!\p{L})(عبد(?=\s+ال)|ابو(?=\s+\p{L}{2}))\s+/gu, "$1");
}

export function nameKey(value: string): string {
  return (value || "").toLowerCase().replace(/[^a-z؀-ۿ]/g, "");
}

const cleanNamePart = memoize((part: string): string => {
  let p = stripJunk(part).replace(PRONOUN_RE, "").replace(BANNER_RE, "");
  const comma = p.indexOf(",");
  if (comma >= 0) {
    const head = p.slice(0, comma);
    const tokens = p
      .slice(comma + 1)
      .split(/[,/|]/)
      .map((t) => stripChars(t.trim().toLowerCase(), "."))
      .filter(Boolean);
    if (tokens.length > 0 && tokens.every((t) => CREDENTIALS.has(t) || t.length <= 4)) p = head;
  }
  p = p.replace(/["`~^*_=<>[\]{}]/g, "").replace(/\s*[-–—]\s*$/, "");
  return stripChars(collapseSpaces(p), " .,-");
});

export function cleanPersonName(first: string, last: string): CleanName {
  const f = cleanNamePart(first);
  const l = cleanNamePart(last);
  return { first: f, last: l, full: `${f} ${l}`.trim() };
}

export const personKey = memoize((name: string): string =>
  cleanNamePart(name).normalize("NFKD").toLowerCase().replace(/[^\p{L}]|ـ/gu, "").replace(/[ىی]/g, "ي").replace(/ة/g, "ه").replace(/ک/g, "ك"));

export const foldArabic = memoize((value: string): string => {
  return value
    .normalize("NFKD")
    .replace(/[\p{M}ـ]/gu, "")
    .replace(/[ىی]/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ک/g, "ك")
    .replace(/(?<!\p{L})([وبل]?)ال(?=\p{L}{2})/gu, "$1");
});

export const cleanPosition = memoize((position: string): { clean: string; primary: string } => {
  let p = stripJunk(position).replace(BANNER_RE, "").replace(HASHTAG_RE, "");
  p = stripChars(p.replace(/\s{2,}/g, " ").trim(), " |-•·,");
  const segments = p.split(TITLE_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
  let primary = segments[0] ?? "";
  if (primary && primary.split(" ").length === 1 && segments.length > 1) {
    const longer = segments.reduce((best, s) => (s.split(" ").length > best.split(" ").length ? s : best), primary);
    if (longer.split(" ").length > 1) primary = longer;
  }
  primary = (primary.split(AT_SPLIT_RE)[0] ?? "").trim();
  return { clean: p, primary };
});

function tidyCompany(company: string): string {
  const c = stripJunk(company).replace(BANNER_RE, "").replace(/\(\s*(?:formerly|ex|previously)[^)]*\)/gi, "").replace(HASHTAG_RE, "");
  return stripChars(c.replace(/\s{2,}/g, " ").trim(), " .,-|•");
}

function latinProbe(company: string): string {
  return collapseSpaces(company.toLowerCase().replace(/[^a-z؀-ۿ ]/g, ""));
}

export const legacyCompanyKey = memoize((company: string): string => {
  const probe = latinProbe(tidyCompany(company));
  let key = probe;
  let changed = true;
  while (changed && key) {
    changed = false;
    for (const suffix of LEGACY_SUFFIXES) {
      if (key.endsWith(" " + suffix)) {
        key = key.slice(0, -(suffix.length + 1)).trim();
        changed = true;
      }
    }
  }
  return collapseSpaces(key) || probe;
});

export const companyKey = memoize((company: string): string => {
  const words = foldText(tidyCompany(company))
    .replace(/^(?:https?:\/\/)?(?:www\.)?/, "")
    .replace(DOMAIN_RE, " ")
    .replace(ACRONYM_RE, (m) => m.replace(/\./g, ""))
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  let start = 0;
  let end = words.length;
  while (end - start > 1 && COMPANY_SUFFIXES.has(words[end - 1]!)) end -= 1;
  while (end - start > 1 && COMPANY_PREFIXES.has(words[start]!)) start += 1;
  return words.slice(start, end).join(" ");
});

function companyKind(company: string, key: string): CompanyKind {
  const probe = latinProbe(company);
  const folded = foldText(company);
  if (FREELANCE_MARKERS.has(probe) || ARABIC_FREELANCE.has(folded)) return "freelance";
  if (!/\p{L}/u.test(key) || (probe && NOT_A_COMPANY.has(probe)) || ARABIC_NOT_A_COMPANY.has(folded)) return "none";
  return "company";
}

export const cleanCompany = memoize((company: string): CleanCompany => {
  const clean = tidyCompany(company);
  const key = companyKey(clean);
  return { clean, key, kind: companyKind(clean, key) };
});

export function isWrongGuess(guess: string): boolean {
  const folded = foldText(guess);
  return FIELD_GUESS_RE.test(folded) || NOT_EMPLOYER_GUESSES.has(folded);
}

export interface CurrentCompany extends CleanCompany {
  raw: string;
  names: string[];
  keys: string[];
}

export function holdsWords(a: string, b: string): boolean {
  return ` ${a} `.includes(` ${b} `);
}

export function currentCompany(headline: string, listed: string[] = [], keyOf: (name: string) => string = companyKey): CurrentCompany {
  const read = (raw: string) => {
    const company = cleanCompany(raw);
    return { raw, ...company, key: company.kind === "company" ? keyOf(company.clean) : company.key };
  };
  const own = read(headline);
  const jobs = listed.map(read);
  const employers = jobs.filter((j) => j.kind === "company");
  const same = own.kind === "company" ? employers.find((j) => j.key === own.key) ?? employers.find((j) => holdsWords(j.key, own.key) || holdsWords(own.key, j.key)) : undefined;
  const main = same ?? employers[0] ?? (own.kind === "none" ? jobs.find((j) => j.kind === "freelance") : undefined) ?? own;
  const byKey = new Map<string, string>();
  for (const job of employers.length > 0 ? [main, ...employers] : [main]) if (job.kind === "company" && !byKey.has(job.key)) byKey.set(job.key, job.clean);
  return { ...main, names: [...byKey.values()], keys: [...byKey.keys()] };
}

export function cleanEmail(email: string): { email: string; valid: boolean } {
  const e = stripJunk(email).toLowerCase();
  return { email: e, valid: EMAIL_RE.test(e) };
}

const MEMBER_ID_SLUG = /^acoa[a-z0-9_-]{10,}$/i;
const MEMBER_ID = /^ACoA[A-Za-z0-9_-]{10,}$/;
const PLAIN_SLUG = /^[a-z0-9\-._]+$/i;

export function connectionSlug(id: string): string {
  const raw = (id || "").trim();
  return MEMBER_ID_SLUG.test(raw) ? raw : canonicalSlug(raw);
}

export function memberIdFrom(url: string): string {
  const id = PROFILE_RE.exec(url || "")?.[1] ?? "";
  return MEMBER_ID.test(id) ? id : "";
}

export function profileKey(url: string): string {
  const slug = connectionSlug(PROFILE_RE.exec(url || "")?.[1] ?? "");
  if (!slug) return "";
  return MEMBER_ID_SLUG.test(slug) ? `member:${slug.toLowerCase()}` : `slug:${slug}`;
}

export function canonicalSlug(slug: string): string {
  const raw = (slug || "").trim();
  if (!raw || MEMBER_ID_SLUG.test(raw)) return "";
  if (PLAIN_SLUG.test(raw)) return raw.toLowerCase();
  try {
    return encodeURIComponent(decodeURIComponent(raw).normalize("NFC").toLowerCase()).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
}

export function slugOf(url: string): string {
  return canonicalSlug(PROFILE_RE.exec(url || "")?.[1] ?? "");
}

export const cleanProfileUrl = memoize((url: string): { url: string; slug: string } => {
  const u = stripJunk(url);
  const slug = slugOf(u);
  return slug ? { url: `https://www.linkedin.com/in/${slug}`, slug } : { url: u, slug: "" };
});

export function greetingName(first: string, full: string): string {
  let cand = (first || "").trim();
  if (!cand && full) cand = full.split(" ")[0] ?? "";
  cand = stripChars(cand.replace(/^(mr|mrs|ms|miss|dr|eng|engr|prof)\.?\s+/i, ""), " .,-");
  if (cand.length < 2 || /^\d+$/.test(cand)) return "";
  const head = cand.charAt(0);
  return /[a-z]/.test(head) ? head.toUpperCase() + cand.slice(1) : cand;
}

const COUNTRY_HINTS: Record<string, string> = {
  jordan: "Jordan", amman: "Jordan", ksa: "Saudi Arabia", saudi: "Saudi Arabia",
  riyadh: "Saudi Arabia", uae: "UAE", dubai: "UAE", abudhabi: "UAE", qatar: "Qatar",
  doha: "Qatar", kuwait: "Kuwait", egypt: "Egypt", cairo: "Egypt", palestine: "Palestine",
  germany: "Germany", berlin: "Germany", uk: "United Kingdom", london: "United Kingdom",
  usa: "United States", canada: "Canada", toronto: "Canada", turkey: "Turkey",
};

export function countryFromSlug(slug: string): string {
  for (const token of (slug || "").split(/[-_]/)) {
    const hit = COUNTRY_HINTS[token];
    if (hit) return hit;
  }
  return "";
}

export function splitHeadline(headline: string): { position: string; company: string } {
  const text = stripJunk(headline);
  const first = (text.split(TITLE_SPLIT_RE)[0] ?? "").trim();
  const parts = first.split(AT_SPLIT_RE);
  if (parts.length >= 2) {
    const position = (parts[0] ?? "").trim();
    const company = parts.slice(1).join(" ").trim();
    if (position && company) return { position: `${position}${text.slice(text.indexOf(first) + first.length)}`.trim(), company };
  }
  return { position: text, company: "" };
}
