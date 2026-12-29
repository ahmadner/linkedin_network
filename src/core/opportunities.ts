import { daysBetween, todayIso } from "./dates";
import { awaitingMe, awaitingThem, FOLLOW_UP_AFTER_DAYS } from "./history";
import { activeOverride, conversations, sameMoment, type Conversation, type InboxOverride } from "./inbox";
import { companyIndex } from "./companies";
import { personKey } from "./text";
import type { TrackedOpportunity } from "./tracker";
import type { CompanyRow, Contact, ConversationAnalysis, Party, Profile, StoredMessage } from "./types";

export type GapKind = "industry" | "company" | "function";
export type GapLevel = "none" | "weak" | "ok";
export type GapNeed = "people" | "recruiter" | "manager";

export interface Gap {
  kind: GapKind;
  target: string;
  contacts: number;
  recruiters: number;
  decisionMakers: number;
  warm: number;
  added30: number;
  level: GapLevel;
  needs: GapNeed[];
  advice: string;
  search: string;
  recruiterSearch: string;
  managerSearch: string;
  best: Contact | null;
}

export type ActionKind = "start" | "reconnect" | "follow_up";

export interface PersonSuggestion {
  contact: Contact;
  action: ActionKind;
  reason: string;
}

export type PlayKind = "intro" | "direct" | "expand" | "reconnect" | "signal";
export type CompanyPlayKind = Extract<PlayKind, "intro" | "direct" | "expand">;

export interface CompanyPlay {
  id: string;
  kind: CompanyPlayKind;
  company: CompanyRow;
  targeted: boolean;
  priority: number;
  person: Contact;
  target: Contact | null;
  warm: number;
  reasons: string[];
}

export interface Dormant {
  id: string;
  contact: Contact;
  lastText: string;
  lastAt: string;
}

export type SignalSource = "ai" | "keywords";

export interface Signal {
  id: string;
  key: string;
  contact: Contact | null;
  name: string;
  source: SignalSource;
  quote: string;
  quoteAt: string;
  lastAt: string;
  awaitingMe: boolean;
  nextStep: string;
  thread: string;
}

export const GAP_KIND_LABEL: Record<GapKind, string> = { industry: "قطاع", company: "شركة", function: "تخصص" };
export const GAP_LEVEL_LABEL: Record<GapLevel, string> = { none: "ما في حدا", weak: "ضعيف", ok: "منيح" };
export const GAP_NEED_LABEL: Record<GapNeed, string> = { people: "ناس أكثر", recruiter: "Recruiter", manager: "مدير بالمجال" };
export const ACTION_LABEL: Record<ActionKind, string> = { start: "ابدأ تواصل", reconnect: "ارجع احكي معه", follow_up: "تابع معه" };
export const PLAY_LABEL: Record<PlayKind, string> = {
  intro: "اطلب تعريف",
  direct: "تواصل مباشر",
  expand: "وسّع المدخل",
  reconnect: "رجّع العلاقة",
  signal: "فرصة بمحادثة",
};

const WEAK_BELOW = 5;
const RECONNECT_AFTER_DAYS = 90;
const PER_COMPANY = 2;
const SIGNAL_DAYS = 60;
const ADDED_DAYS = 30;
const HR_FUNCTION = "HR & Recruiting";
const RECRUITER_TITLE = "Technical Recruiter";
const DONE_STATUS = "Closed - no fit";

const SIGNAL_RE =
  /\b(vacanc\w*|openings?|open\s+(?:role|position)s?|hiring|interview\w*|cv|resume|referr\w*|refer\s+you|job\s+(?:offer|opening|opportunit\w*|post\w*|description)|position|apply|application)\b|résumé|وظيف[؀-ۿ]*|شاغر|مقابل[ةه]|سيرت[كي]|السيرة\s*الذاتية|(?<![؀-ۿ])[وبل]?(?:ال|لل)?سي\s*في(?![؀-ۿ])|ترشيح|رشّح|رشح[؀-ۿ]*|توظيف|فرص[ةه]?\s*(?:عمل|شغل)|تقديم|قدّم/i;

export function linkedinPeopleSearch(keywords: string): string {
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(keywords.trim())}`;
}

export function linkedinCompanySearch(keywords: string): string {
  return `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(keywords.trim())}`;
}

export function isTwoWay(c: Contact): boolean {
  return c.history.sentByMe > 0 && c.history.received > 0;
}

export function isValuable(c: Contact): boolean {
  return c.bucket === "A" || c.bucket === "B" || c.isRecruiter;
}

function isClosed(c: Contact): boolean {
  return c.tracking.status === DONE_STATUS;
}

function isExcluded(c: Contact): boolean {
  return c.bucket === "X";
}

function isWaitingReply(c: Contact): boolean {
  return c.mode === "nudge" && c.daysSinceContact !== null && c.daysSinceContact < FOLLOW_UP_AFTER_DAYS;
}

function isHiringSide(c: Contact, functions: Set<string>): boolean {
  return c.isRecruiter || (c.isDecisionMaker && (functions.size === 0 || functions.has(c.function)));
}

function recentlyAdded(c: Contact, today: string): boolean {
  return c.connectedDate !== null && daysBetween(c.connectedDate, today) <= ADDED_DAYS;
}

function needsFor(kind: GapKind, target: string, contacts: number, recruiters: number, decisionMakers: number): GapNeed[] {
  const needs: GapNeed[] = [];
  if (contacts < WEAK_BELOW) needs.push("people");
  const hr = kind === "function" && target === HR_FUNCTION;
  if (kind !== "function" && recruiters === 0) needs.push("recruiter");
  if (!hr && decisionMakers === 0) needs.push("manager");
  return needs;
}

function adviceFor(kind: GapKind, target: string, gap: Pick<Gap, "contacts" | "needs" | "best">): string {
  const where = kind === "company" ? `بـ ${target}` : kind === "industry" ? `بقطاع ${target}` : `بتخصص ${target}`;
  if (gap.contacts === 0) {
    return kind === "company"
      ? `ما بتعرف حدا ${where}. ابعت دعوة لـ Recruiter فيها، وبعده لمدير الفريق اللي بدك تشتغل فيه.`
      : `ما عندك حدا ${where}. ضيف 3 لـ 5 أشخاص، أولهم Recruiters وبعدهم مدراء.`;
  }
  const missing = gap.needs.filter((n) => n !== "people").map((n) => GAP_NEED_LABEL[n]);
  const entry = gap.best ? ` أقرب مدخل عندك ${gap.best.fullName}${isTwoWay(gap.best) ? "، وبتحكوا مع بعض" : ""}.` : "";
  if (missing.length > 0) return `عندك ${gap.contacts} ${where} بس ما في ${missing.join(" ولا ")}. ضيف واحد أو اثنين.${entry}`;
  if (gap.needs.includes("people")) return `عندك ${gap.contacts} بس ${where}. وسّع عشان يكون عندك أكثر من مدخل.${entry}`;
  return `تغطيتك ${where} منيحة.${entry}`;
}

function bestEntry(members: Contact[]): Contact | null {
  let best: Contact | null = null;
  for (const c of members) {
    if (isClosed(c)) continue;
    if (!best || Number(isTwoWay(c)) - Number(isTwoWay(best)) > 0 || (isTwoWay(c) === isTwoWay(best) && c.score > best.score)) best = c;
  }
  return best;
}

export function networkGaps(contacts: Contact[], profile: Profile, today = todayIso()): Gap[] {
  const t = profile.targeting;
  const location = profile.me.location.split(",")[0]?.trim() ?? "";
  const fields = new Set(t.target_functions.filter((fn) => fn !== HR_FUNCTION));
  const managesField = (c: Contact): boolean => c.isDecisionMaker && c.function !== HR_FUNCTION && (fields.size === 0 || fields.has(c.function));
  const leadTitle = (fn: string): string => fn === HR_FUNCTION ? "Talent Acquisition Manager" : `${fn.split("&")[0]?.trim() || fn} Manager`;
  const mainFunction = t.target_functions.find((fn) => fn !== HR_FUNCTION) ?? "Engineering & Software";
  const byCompany = new Map<string, Contact[]>();
  const byIndustry = new Map<string, Contact[]>();
  const byFunction = new Map<string, Contact[]>();
  const add = (map: Map<string, Contact[]>, key: string, c: Contact): void => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(c);
    else map.set(key, [c]);
  };
  for (const c of contacts) {
    if (isExcluded(c)) continue;
    for (const key of c.companyKeys) add(byCompany, key, c);
    add(byIndustry, c.industry, c);
    add(byFunction, c.function, c);
  }
  const gaps: Gap[] = [];
  const push = (kind: GapKind, target: string, members: Contact[], scope: string): void => {
    let recruiters = 0;
    let decisionMakers = 0;
    let warm = 0;
    let added30 = 0;
    for (const c of members) {
      if (c.isRecruiter) recruiters += 1;
      if (kind === "function" ? c.isDecisionMaker : managesField(c)) decisionMakers += 1;
      if (isTwoWay(c)) warm += 1;
      if (recentlyAdded(c, today)) added30 += 1;
    }
    const contacts = members.length;
    const needs = needsFor(kind, target, contacts, recruiters, decisionMakers);
    const level: GapLevel = contacts === 0 ? "none" : needs.length > 0 ? "weak" : "ok";
    const recruiterSearch = linkedinPeopleSearch([RECRUITER_TITLE, scope, kind === "company" ? "" : location].filter(Boolean).join(" "));
    const managerSearch = linkedinPeopleSearch([leadTitle(kind === "function" ? target : mainFunction), scope, kind === "company" ? "" : location].filter(Boolean).join(" "));
    const best = bestEntry(members);
    const base = { contacts, needs, best };
    gaps.push({
      kind, target, contacts, recruiters, decisionMakers, warm, added30, level, needs, best,
      advice: adviceFor(kind, target, base),
      search: needs.includes("recruiter") ? recruiterSearch : needs.includes("manager") || kind === "function" ? managerSearch : recruiterSearch,
      recruiterSearch,
      managerSearch,
    });
  };

  const { keyOf } = companyIndex(contacts.flatMap((c) => c.companyAliases));
  for (const company of t.target_companies) {
    const key = keyOf(company);
    if (key) push("company", company, byCompany.get(key) ?? [], company);
  }
  for (const industry of t.target_industries) push("industry", industry, byIndustry.get(industry) ?? [], industry.split("&")[0]?.trim() ?? industry);
  for (const fn of t.target_functions) push("function", fn, byFunction.get(fn) ?? [], "");
  const order: Record<GapLevel, number> = { none: 0, weak: 1, ok: 2 };
  const kindOrder: Record<GapKind, number> = { company: 0, industry: 1, function: 2 };
  return gaps.sort((a, b) => order[a.level] - order[b.level] || kindOrder[a.kind] - kindOrder[b.kind] || a.contacts - b.contacts);
}

function scoreReason(c: Contact): string {
  const role = c.positionPrimary || c.positionClean;
  const bits = [c.archetypeLabel, role && c.companyClean ? `${role} @ ${c.companyClean}` : role || c.companyClean, `نقاط ${c.score}`];
  return bits.filter(Boolean).join(" · ");
}

export function followUpDue(c: Contact): boolean {
  return awaitingThem(c) && c.bucket !== "X" && c.bucket !== "D" && (c.daysSinceContact ?? 0) >= FOLLOW_UP_AFTER_DAYS;
}

function worthReconnecting(c: Contact): boolean {
  return c.mode === "reconnect" && (c.daysSinceContact ?? Infinity) >= RECONNECT_AFTER_DAYS;
}

export function worthStarting(c: Contact): boolean {
  if ((c.bucket !== "A" && c.bucket !== "B") || isClosed(c) || awaitingMe(c)) return false;
  return c.mode === "cold" || worthReconnecting(c);
}

export function suggestPeople(contacts: Contact[], limit = 60): PersonSuggestion[] {
  const out: PersonSuggestion[] = [];
  const perCompany = new Map<string, number>();
  const take = (c: Contact): boolean => {
    const key = c.companyKey || c.id;
    const used = perCompany.get(key) ?? 0;
    if (used >= PER_COMPANY) return false;
    perCompany.set(key, used + 1);
    return true;
  };
  const ranked = [...contacts].sort((a, b) => b.score - a.score || a.idx - b.idx);

  for (const c of ranked) {
    if (!followUpDue(c)) continue;
    if (take(c)) out.push({ contact: c, action: "follow_up", reason: `بعتتله قبل ${c.daysSinceContact ?? "?"} يوم وما رد. ${scoreReason(c)}` });
  }
  for (const c of ranked) {
    if (!worthStarting(c) || c.mode !== "reconnect") continue;
    if (take(c)) out.push({ contact: c, action: "reconnect", reason: `حكيتوا قبل، وآخر تواصل قبل ${c.daysSinceContact ?? "?"} يوم. ${scoreReason(c)}` });
  }
  for (const c of ranked) {
    if (!worthStarting(c) || c.mode !== "cold") continue;
    if (take(c)) out.push({ contact: c, action: "start", reason: `ما في تواصل بينكم لسا. ${scoreReason(c)}` });
  }
  const order: Record<ActionKind, number> = { follow_up: 0, reconnect: 1, start: 2 };
  return out.sort((a, b) => b.contact.score - a.contact.score || order[a.action] - order[b.action]).slice(0, limit);
}

export function playId(kind: PlayKind, personId: string, targetId = "", otherCompany = ""): string {
  return `${kind}|${personId}|${targetId}${otherCompany ? `|${otherCompany}` : ""}`.slice(0, 300);
}

function byWarmth(a: Contact, b: Contact): number {
  return (a.daysSinceContact ?? Infinity) - (b.daysSinceContact ?? Infinity) || b.score - a.score;
}

function byReach(a: Contact, b: Contact): number {
  return Number(b.isRecruiter) - Number(a.isRecruiter) || b.score - a.score;
}

export function companyPlays(contacts: Contact[], companies: CompanyRow[], profile: Profile): CompanyPlay[] {
  const t = profile.targeting;
  const { keyOf } = companyIndex(contacts.flatMap((c) => c.companyAliases));
  const targetKeys = new Set(t.target_companies.map(keyOf).filter(Boolean));
  const excluded = new Set(t.excluded_companies.map(keyOf).filter(Boolean));
  const industries = new Set(t.target_industries);
  const functions = new Set(t.target_functions);
  const members = new Map<string, Contact[]>();
  for (const c of contacts) {
    if (isClosed(c) || isExcluded(c)) continue;
    for (const key of c.companyKeys) {
      const list = members.get(key);
      if (list) list.push(c);
      else members.set(key, [c]);
    }
  }
  const plays: CompanyPlay[] = [];
  for (const company of companies) {
    if (excluded.has(company.key)) continue;
    const targeted = targetKeys.has(company.key);
    if (!targeted && !industries.has(company.industry)) continue;
    const people = members.get(company.key) ?? [];
    if (people.length === 0) continue;
    const warm = people.filter(isTwoWay).sort(byWarmth);
    const reachable = people.filter((c) => isHiringSide(c, functions) && c.history.sentByMe === 0 && !isTwoWay(c)).sort(byReach);
    const insider = warm.find((c) => isHiringSide(c, functions));
    const bridge = warm[0];
    const target = reachable[0];
    let kind: CompanyPlayKind;
    let person: Contact;
    let goal: Contact | null = null;
    if (insider) {
      kind = "direct";
      person = insider;
    } else if (bridge && target) {
      kind = "intro";
      person = bridge;
      goal = target;
    } else if (target) {
      kind = "direct";
      person = target;
    } else {
      const contact = bridge ?? people.filter((c) => !isWaitingReply(c)).sort((a, b) => b.score - a.score)[0];
      if (!contact) continue;
      kind = "expand";
      person = contact;
    }
    if (kind === "expand" && !targeted && person.bucket !== "A" && person.bucket !== "B" && !isTwoWay(person)) continue;
    const reasons: string[] = [targeted ? "من شركاتك المستهدفة" : `بقطاع ${company.industry}`, `بتعرف ${company.count} فيها`];
    const lead = insider ?? bridge;
    if (lead) reasons.push(`${lead.fullName} بتحكوا مع بعض${lead.daysSinceContact !== null ? `، آخر حكي قبل ${lead.daysSinceContact} يوم` : ""}`);
    if (company.hasRecruiter) reasons.push("في Recruiter");
    if (company.decisionMakers > 0) reasons.push(`${company.decisionMakers} صاحب قرار`);
    const kindWeight: Record<CompanyPlayKind, number> = { intro: 30, direct: 18, expand: 6 };
    const fresh = lead && lead.daysSinceContact !== null ? Math.max(0, 10 - Math.floor(lead.daysSinceContact / 30)) : 0;
    const priority = Math.round((targeted ? 40 : 12) + kindWeight[kind] + (company.hasRecruiter ? 8 : 0) + Math.min(10, company.count) + fresh + Math.max(person.score, goal?.score ?? 0) / 5);
    plays.push({ id: playId(kind, person.id, goal?.id ?? "", person.companyKey === company.key ? "" : company.key), kind, company, targeted, priority, person, target: goal, warm: warm.length, reasons });
  }
  return plays.sort((a, b) => b.priority - a.priority || b.company.count - a.company.count);
}

function lastIncoming(history: StoredMessage[]): StoredMessage | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) if (!history[i]!.outgoing && history[i]!.content.trim()) return history[i];
  return history[history.length - 1];
}

export function dormantContacts(contacts: Contact[], historyOf: (c: Contact) => StoredMessage[]): Dormant[] {
  return contacts
    .filter((c) => isValuable(c) && isTwoWay(c) && !isClosed(c) && !isExcluded(c) && (c.daysSinceContact ?? 0) >= RECONNECT_AFTER_DAYS)
    .sort((a, b) => b.score - a.score || (a.daysSinceContact ?? 0) - (b.daysSinceContact ?? 0))
    .map((contact) => {
      const last = lastIncoming(historyOf(contact));
      return { id: playId("reconnect", contact.id), contact, lastText: last?.content.replace(/\s+/g, " ").trim() ?? "", lastAt: last?.at ?? contact.history.lastContact ?? "" };
    });
}

function snippetAround(text: string, at: number, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const hit = text.slice(0, at).replace(/\s+/g, " ").trimStart().length;
  const start = Math.max(0, Math.min(hit - Math.floor(max / 3), clean.length - max));
  return `${start > 0 ? "…" : ""}${clean.slice(start, start + max).trim()}${start + max < clean.length ? "…" : ""}`;
}

function signalMatch(conv: Conversation, since: string): { message: StoredMessage; index: number } | null {
  for (let i = conv.items.length - 1; i >= 0; i -= 1) {
    const m = conv.items[i]!.message;
    if (m.at.slice(0, 10) < since) break;
    if (m.outgoing) continue;
    const hit = SIGNAL_RE.exec(m.content);
    if (hit) return { message: m, index: hit.index };
  }
  return null;
}

export interface SignalInput {
  contacts: Contact[];
  messages: StoredMessage[];
  analyses: Record<string, ConversationAnalysis>;
  inbox: Record<string, InboxOverride>;
  opportunities?: Record<string, TrackedOpportunity>;
  today: string;
}


export function opportunitySignals(input: SignalInput): Signal[] {
  const { contacts, messages, analyses, inbox, opportunities = {}, today } = input;
  const bySlug = new Map<string, Contact>();
  const byName = new Map<string, Contact | null>();
  for (const c of contacts) {
    if (c.slug) bySlug.set(c.slug, c);
    const key = personKey(c.fullName);
    if (key) byName.set(key, byName.has(key) ? null : c);
  }
  const all = conversations(messages);
  const talked = new Set(all.flatMap((conv) => conv.people.map((p) => p.slug)).filter((slug) => bySlug.has(slug)));
  const find = (party: Party): Contact | null => {
    const known = party.slug ? bySlug.get(party.slug) : undefined;
    if (known) return known;
    const named = byName.get(personKey(party.name));
    return named && !(party.slug && talked.has(named.slug)) ? named : null;
  };
  const since = new Date(Date.parse(today) - SIGNAL_DAYS * 86_400_000).toISOString().slice(0, 10);
  const out: Signal[] = [];
  const seen = new Set<string>();
  for (const conv of all) {
    if (conv.last.at.slice(0, 10) < since) break;
    if (conv.people.length !== 1) continue;
    const override = activeOverride(conv, inbox);
    if (override?.status === "done") continue;
    const party = conv.people[0]!;
    const contact = find(party);
    if (contact && (isClosed(contact) || isExcluded(contact))) continue;
    const id = playId("signal", contact?.id ?? `conversation:${conv.key}`);
    if (seen.has(id)) continue;
    const tracked = opportunities[id];
    if (tracked?.stage === "closed" && conv.last.at <= (tracked.stageAt || tracked.updatedAt)) continue;
    const analysis = analyses[`conversation:${conv.key}`.slice(0, 300)] ?? (contact ? analyses[contact.id] : undefined);
    const aiFresh = analysis && sameMoment(analysis.lastMessageAt, conv.last.at);
    if (aiFresh && analysis.stage === "closed") continue;
    const ai = analysis?.stage === "opportunity";
    const match = ai ? null : signalMatch(conv, since);
    if (!ai && !match) continue;
    const quoteSource = match?.message ?? lastIncoming(conv.items.map((i) => i.message));
    const awaiting = (override?.status ?? conv.status) === "awaiting_me";
    const days = daysBetween(conv.last.at.slice(0, 10), today);
    const nextStep = ai && aiFresh && analysis.next_step_ar
      ? analysis.next_step_ar
      : awaiting ? "هم آخر من كتب. ردّ عليهم اليوم وثبّت الخطوة الجاية (موعد، CV، أو اسم الشخص المسؤول)."
        : days >= FOLLOW_UP_AFTER_DAYS ? `آخر رسالة منك قبل ${days} يوم. ابعت متابعة قصيرة واسأل عن الخطوة الجاية.`
          : "رديت عليهم. استنى ردّهم كم يوم، وجهّز اللي ممكن يطلبوه.";
    seen.add(id);
    out.push({
      id,
      key: conv.key,
      contact,
      name: contact?.fullName ?? party.name,
      source: ai ? "ai" : "keywords",
      quote: quoteSource ? snippetAround(quoteSource.content, match?.index ?? 0) : "",
      quoteAt: quoteSource?.at ?? conv.last.at,
      lastAt: conv.last.at,
      awaitingMe: awaiting,
      nextStep,
      thread: conv.thread,
    });
  }
  return out.sort((a, b) => Number(b.awaitingMe) - Number(a.awaitingMe) || Number(b.source === "ai") - Number(a.source === "ai") || b.lastAt.localeCompare(a.lastAt));
}
