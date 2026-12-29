import { cleanCompany, companyKey, foldText, holdsWords } from "./text";

const KNOWN_ALIASES: Record<string, string[]> = {
  "arab bank": ["البنك العربي"],
  amazon: ["امازون"],
  apple: ["ابل"],
  aramco: ["ارامكو", "saudi aramco", "ارامكو السعوديه"],
  aramex: ["ارامكس"],
  estarta: ["estarta solutions", "استارتا"],
  google: ["جوجل", "غوغل"],
  hsoub: ["حسوب"],
  "jordan university of science and technology": ["جامعه العلوم والتكنولوجيا الاردنيه"],
  jawwal: ["جوال"],
  khamsat: ["خمسات"],
  microsoft: ["مايكروسوفت"],
  mostaql: ["مستقل"],
  noon: ["نون"],
  orange: ["اورانج", "اورنج"],
  paltel: ["بالتل"],
  talabat: ["طلبات"],
  umniah: ["امنيه"],
  "university of jordan": ["الجامعه الاردنيه"],
  "yarmouk university": ["جامعه اليرموك"],
  zain: ["زين"],
};

const ARABIC_RUN = /\p{Script=Arabic}[\p{Script=Arabic}\p{M}\s]*/gu;
const NAME_BREAK = /[|()[\]/•·:–—,،]|\s-\s/;
const MIN_NAME = 2;

const compact = (key: string): string => key.replaceAll(" ", "");

const KNOWN_KEY = new Map<string, string>();
const KNOWN_NAMES = new Map<string, string[]>();
for (const [main, others] of Object.entries(KNOWN_ALIASES)) {
  const names = [main, ...others.map(foldText)];
  for (const name of names) KNOWN_KEY.set(compact(companyKey(name)), main);
  KNOWN_NAMES.set(main, names);
}

export interface CompanyIndex {
  keyOf: (name: string) => string;
  namesOf: (key: string) => string[];
}

export function twoScriptNames(name: string): { latin: string; arabic: string } | null {
  const runs = (name.match(ARABIC_RUN) ?? []).map((r) => r.trim()).filter(Boolean);
  if (runs.length !== 1) return null;
  const at = name.indexOf(runs[0]!);
  const before = name.slice(0, at);
  const after = name.slice(at + runs[0]!.length);
  if (/[a-z]/i.test(before) === /[a-z]/i.test(after)) return null;
  const rest = /[a-z]/i.test(before) ? before : after;
  const edge = rest === before ? rest.slice(-4) : rest.slice(0, 4);
  if (!NAME_BREAK.test(edge)) return null;
  const latin = companyKey(rest);
  const arabic = companyKey(runs[0]!);
  return latin.length >= MIN_NAME && arabic.length >= MIN_NAME ? { latin, arabic } : null;
}

function knownPair({ latin, arabic }: { latin: string; arabic: string }): string | undefined {
  const known = KNOWN_KEY.get(compact(arabic));
  return KNOWN_KEY.get(compact(latin)) ?? (known && holdsWords(latin, known) ? known : undefined);
}

function longest(a: string, b: string): string {
  return b.length > a.length || (b.length === a.length && b < a) ? b : a;
}

export function companyIndex(names: Iterable<string>): CompanyIndex {
  const distinct = new Set<string>();
  for (const name of names) {
    const company = cleanCompany(name);
    if (company.kind === "company") distinct.add(company.clean);
  }

  const arabicOf = new Map<string, Set<string>>();
  const latinOf = new Map<string, Set<string>>();
  const pairs = new Map<string, { latin: string; arabic: string }>();
  const link = (map: Map<string, Set<string>>, from: string, to: string): void => {
    map.set(from, (map.get(from) ?? new Set()).add(to));
  };
  for (const name of distinct) {
    const pair = twoScriptNames(name);
    if (!pair) continue;
    pairs.set(compact(companyKey(name)), pair);
    link(arabicOf, compact(pair.latin), compact(pair.arabic));
    link(latinOf, compact(pair.arabic), compact(pair.latin));
  }

  const main = new Map<string, string>();
  const spaced = new Map<string, string>();
  for (const [full, pair] of pairs) {
    const known = knownPair(pair);
    if (known) {
      main.set(full, compact(known));
      continue;
    }
    const latin = compact(pair.latin);
    const arabic = compact(pair.arabic);
    if (KNOWN_KEY.has(arabic) || arabicOf.get(latin)!.size !== 1 || latinOf.get(arabic)!.size !== 1) continue;
    main.set(full, latin);
    main.set(arabic, latin);
    spaced.set(latin, longest(spaced.get(latin) ?? pair.latin, pair.latin));
  }

  const groupOf = (name: string): { group: string; key: string } => {
    const key = companyKey(name);
    const own = compact(key);
    return { group: main.get(own) ?? own, key };
  };
  for (const name of distinct) {
    const { group, key } = groupOf(name);
    const variant = compact(key) === group ? key : group;
    const current = spaced.get(group);
    spaced.set(group, current === undefined ? variant : longest(current, variant));
  }

  const keyOf = (name: string): string => {
    const { group, key } = groupOf(name);
    return KNOWN_KEY.get(group) ?? spaced.get(group) ?? key;
  };
  const byKey = new Map<string, string[]>();
  for (const name of distinct) {
    const key = keyOf(name);
    const list = byKey.get(key);
    if (list) list.push(name);
    else byKey.set(key, [...(KNOWN_NAMES.get(key) ?? []), name]);
  }
  return { keyOf, namesOf: (key) => byKey.get(key) ?? [] };
}

export const INDUSTRY_WORDS_AR: Record<string, string> = {
  "Government & Public Sector": "حكومة قطاع عام وزارة",
  "NGO & International Orgs": "منظمات جمعيات خيرية",
  Education: "تعليم جامعات مدارس",
  "Healthcare & Pharma": "صحة رعاية طبية مستشفيات أدوية",
  "Banking & Finance": "بنوك مالية تمويل تأمين",
  Telecom: "اتصالات",
  "Energy & Utilities": "طاقة كهرباء مياه نفط",
  "Logistics & Transport": "نقل شحن لوجستيات",
  "Construction & Real Estate": "مقاولات إنشاءات عقارات",
  "Manufacturing & Industrial": "صناعة تصنيع مصانع",
  "Agriculture & Food": "زراعة أغذية",
  "Hospitality & Tourism": "سياحة ضيافة فنادق مطاعم",
  "E-commerce & Retail": "تجارة إلكترونية تجزئة متاجر",
  "Media & Entertainment": "إعلام ترفيه إعلان",
  "Consulting & Professional Services": "استشارات خدمات مهنية",
  "Software & IT Services": "برمجيات تكنولوجيا تقنية معلومات",
  "Freelance / Self-employed": "عمل حر",
};
