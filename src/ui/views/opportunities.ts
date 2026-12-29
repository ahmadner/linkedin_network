import { generatePlayMessage, suggestNetworkMoves } from "../../ai/features";
import { conversationIndex } from "../../core/conversations";
import { daysBetween, localStamp, todayIso } from "../../core/dates";
import { profileLink, threadUrl } from "../../core/links";
import {
  companyPlays, dormantContacts, GAP_KIND_LABEL, GAP_LEVEL_LABEL, isTwoWay, linkedinCompanySearch, linkedinPeopleSearch, networkGaps, opportunitySignals, PLAY_LABEL,
  type CompanyPlay, type CompanyPlayKind, type Dormant, type Gap, type PlayKind, type Signal,
} from "../../core/opportunities";
import { PlayWriter, type PlayBrief } from "../../core/plays";
import { effectiveStage, newOpportunity, OPP_STAGE_LABEL, OPP_STAGES, stageRank, trackingStatusFor, type OppStage, type TrackedOpportunity } from "../../core/tracker";
import type { Contact, Lang, StoredMessage } from "../../core/types";
import { newTracking } from "../../core/pipeline";
import type { Column } from "../../io/excel";
import { canMessage } from "../../core/sendQueue";
import { textDir } from "../analysis";
import { confirmDialog } from "../confirm";
import { ago, avatar, badge, exportLinks, noData, runAi, type Ctx } from "../context";
import { copyText, fmtNumber, h, select } from "../dom";
import { icon, type IconName } from "../icons";
import { openContact } from "./contacts";
import { openConversation } from "./messages";
import { queueMessages } from "./outreach";

const PLAY_STEP = 8;
const DORMANT_STEP = 6;
const SIGNAL_STEP = 4;
const BOARD_STAGES: OppStage[] = ["idea", "contacted", "replied", "meeting"];
const WEAK_BELOW = 5;

type PlayFilter = "" | CompanyPlayKind;

const view = { filter: "" as PlayFilter, shown: PLAY_STEP, dormant: DORMANT_STEP, signals: SIGNAL_STEP, open: "", lang: "ar" as Lang, texts: new Map<string, string>(), closed: false };

interface Model {
  contacts: Contact[];
  byId: Map<string, Contact>;
  history: (c: Pick<Contact, "slug" | "fullName">) => StoredMessage[];
  signals: Signal[];
  plays: CompanyPlay[];
  dormant: Dormant[];
  gaps: Gap[];
  tracked: Array<{ record: TrackedOpportunity; contact: Contact | null; stage: OppStage }>;
}

interface Brief extends PlayBrief {
  id: string;
  title: string;
}

const PLAY_TONE: Record<PlayKind, string> = { intro: "good", direct: "", expand: "muted-badge", reconnect: "warn", signal: "good" };
const STAGE_TONE: Record<OppStage, string> = { idea: "muted-badge", contacted: "", replied: "warn", meeting: "good", closed: "muted-badge" };

const PLAY_COLUMNS: Array<Column<CompanyPlay>> = [
  ["Company", (p) => p.company.name, 28],
  ["Industry", (p) => p.company.industry, 22],
  ["Move", (p) => p.kind, 10],
  ["Contact", (p) => p.person.fullName, 24],
  ["Contact Role", (p) => p.person.positionPrimary || p.person.positionClean, 28],
  ["Target", (p) => p.target?.fullName ?? "", 24],
  ["Target Role", (p) => p.target ? p.target.positionPrimary || p.target.positionClean : "", 28],
  ["Priority", (p) => p.priority, 9],
  ["Why", (p) => p.reasons.join("; "), 60],
  ["LinkedIn Profile", (p) => p.person.profileUrl, 34],
];

const GAP_COLUMNS: Array<Column<Gap>> = [
  ["Type", (g) => g.kind, 10],
  ["Target", (g) => g.target, 28],
  ["Contacts", (g) => g.contacts, 10],
  ["Recruiters", (g) => g.recruiters, 10],
  ["Decision Makers", (g) => g.decisionMakers, 14],
  ["Warm", (g) => g.warm, 8],
  ["Added 30 Days", (g) => g.added30, 12],
  ["Level", (g) => g.level, 8],
  ["Missing", (g) => g.needs.join(", "), 24],
  ["Advice", (g) => g.advice, 60],
  ["Recruiter Search", (g) => g.recruiterSearch, 40],
  ["Manager Search", (g) => g.managerSearch, 40],
];

function external(href: string, label: string, className = "button secondary small"): HTMLElement {
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", class: className }, label, icon("external"));
}

function roleOf(c: Contact): string {
  return c.positionPrimary || c.positionClean;
}

function sectionHead(id: string, iconName: IconName, title: string, count: number | null, ...extra: Array<HTMLElement | null>): HTMLElement {
  return h("div", { class: "card-head" },
    h("h2", { class: "with-icon", id }, icon(iconName), title, count !== null && count > 0 ? h("span", { class: "count-pill" }, fmtNumber(count)) : null),
    ...extra);
}

function buildModel(ctx: Ctx): Model {
  const state = ctx.store.state;
  const { contacts, companies } = ctx.store.analysis;
  const today = todayIso();
  const index = conversationIndex(state.dataset);
  const history = (c: Pick<Contact, "slug" | "fullName">): StoredMessage[] => index.of(c);
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const tracked = Object.values(state.opportunities).map((record) => {
    const contact = byId.get(record.contactId) ?? null;
    return { record, contact, stage: effectiveStage(record, contact, contact ? history(contact) : []) };
  }).sort((a, b) => b.record.updatedAt.localeCompare(a.record.updatedAt));
  const isOpen = (move: { id: string }): boolean => state.opportunities[move.id]?.stage !== "closed";
  return {
    contacts,
    byId,
    history,
    signals: opportunitySignals({ opportunities: state.opportunities, contacts, messages: state.dataset.messages, analyses: state.ai.analyses, inbox: state.inbox, today }),
    plays: companyPlays(contacts, companies, state.profile).filter(isOpen),
    dormant: dormantContacts(contacts, history).filter(isOpen),
    gaps: networkGaps(contacts, state.profile, today),
    tracked,
  };
}

function titleOf(brief: Omit<Brief, "title" | "id">): string {
  const p = brief.person.fullName;
  switch (brief.kind) {
    case "intro": return `تعريف على ${brief.target?.fullName ?? ""} عن طريق ${p}`;
    case "direct": return `تواصل مباشر مع ${p}`;
    case "expand": return `مدخل جديد عن طريق ${p}`;
    case "reconnect": return `رجّع العلاقة مع ${p}`;
    case "signal": return `فرصة بالمحادثة مع ${p}`;
  }
}

function brief(kind: PlayKind, id: string, person: Contact, target: Contact | null, company: string): Brief {
  const base = { kind, person, target, company };
  return { ...base, id, title: titleOf(base) };
}

function syncTracking(ctx: Ctx, contactId: string, stage: OppStage): void {
  const current = { ...newTracking(), ...ctx.store.state.tracking[contactId] };
  const status = trackingStatusFor(stage, current.status);
  if (status === current.status) return;
  const dateSent = stage === "idea" ? current.dateSent : stage === "contacted" ? todayIso() : current.dateSent || todayIso();
  ctx.store.update((s) => (s.tracking[contactId] = { ...current, status, dateSent }));
}

function track(ctx: Ctx, b: Brief, patch: Partial<TrackedOpportunity> = {}): void {
  ctx.store.update((s) => {
    const now = new Date().toISOString();
    const current = s.opportunities[b.id];
    s.opportunities[b.id] = current
      ? { ...current, ...patch, updatedAt: now }
      : newOpportunity({ id: b.id, kind: b.kind, contactId: b.person.id, targetId: b.target?.id ?? "", company: b.company, title: b.title, stage: b.kind === "signal" ? "replied" : "idea", ...patch });
  }, { recompute: false });
}

function setStage(ctx: Ctx, record: TrackedOpportunity, stage: OppStage): void {
  ctx.store.update((s) => {
    const current = s.opportunities[record.id];
    const now = new Date().toISOString();
    if (current) s.opportunities[record.id] = { ...current, stage, stageAt: now, updatedAt: now };
  }, { recompute: false });
  syncTracking(ctx, record.contactId, stage);
}

function draftOf(ctx: Ctx, b: Brief, lang: Lang): string {
  const typed = view.texts.get(`${b.id}|${lang}`);
  if (typed !== undefined) return typed;
  const saved = ctx.store.state.opportunities[b.id];
  const stored = lang === "ar" ? saved?.draftAr : saved?.draftEn;
  return stored || new PlayWriter(ctx.store.state.profile).build(b)[lang];
}

function composer(ctx: Ctx, m: Model, b: Brief, rerender: () => void): HTMLElement {
  const lang = view.lang;
  const saved = ctx.store.state.opportunities[b.id];
  const area = h("textarea", { rows: 9, dir: lang === "ar" ? "rtl" : "ltr", "aria-label": "نص الرسالة" });
  area.value = draftOf(ctx, b, lang);
  area.addEventListener("input", () => view.texts.set(`${b.id}|${lang}`, area.value));
  const history = m.history(b.person);
  const thread = threadUrl(history);
  const profile = profileLink(b.person.profileUrl);
  const write = async (): Promise<void> => {
    const out = await runAi(ctx, "الذكاء الاصطناعي بيكتب الرسالة…", (cfg) => generatePlayMessage(b, ctx.store.state.profile, history, cfg));
    if (!out) return;
    view.texts.delete(`${b.id}|ar`);
    view.texts.delete(`${b.id}|en`);
    track(ctx, b, { draftAr: out.ar, draftEn: out.en, draftModel: out.model });
    rerender();
  };
  const copy = h("button", { type: "button", class: "secondary small" }, icon("copy"), "نسخ");
  copy.addEventListener("click", () => void copyText(area.value).then((ok) => {
    copy.lastChild!.textContent = ok ? "انّسخ ✓" : "ما زبط النسخ";
  }));
  const keep = (): void => {
    const other = lang === "ar" ? "en" : "ar";
    track(ctx, b, { [lang === "ar" ? "draftAr" : "draftEn"]: area.value, [other === "ar" ? "draftAr" : "draftEn"]: draftOf(ctx, b, other) });
  };
  const queue = (): void => {
    keep();
    queueMessages(ctx, [{ contact: b.person, text: area.value }]);
  };
  const sent = (): void => {
    keep();
    const record = ctx.store.state.opportunities[b.id];
    const stage = m.tracked.find((t) => t.record.id === b.id)?.stage ?? record?.stage;
    if (record && stage && stageRank(stage) < stageRank("contacted")) setStage(ctx, record, "contacted");
    view.open = "";
    ctx.toast("انحفظت بمتابعة الفرص. لما يرد، المرحلة بتتحدّث لحالها بعد المزامنة.");
    rerender();
  };
  return h("div", { class: "composer" },
    h("div", { class: "composer-head" },
      h("div", { class: "segmented", role: "group", "aria-label": "لغة الرسالة" },
        (["ar", "en"] as const).map((l) => h("button", { type: "button", "aria-pressed": String(lang === l), onclick: () => { view.texts.set(`${b.id}|${lang}`, area.value); view.lang = l; rerender(); } }, l === "ar" ? "عربي" : "English"))),
      h("span", { class: "muted small" }, saved?.draftModel ? `مكتوبة بـ ${saved.draftModel}` : "قالب جاهز من ملفك. عدّل عليه أو خلّي الذكاء الاصطناعي يكتبها."),
    ),
    area,
    h("div", { class: "row tight wrap" },
      h("button", { type: "button", class: "secondary small", onclick: () => void write() }, icon("spark"), saved?.draftModel ? "اكتبها من جديد" : "اكتبها بالذكاء الاصطناعي"),
      copy,
      canMessage(b.person) ? h("button", { type: "button", class: "secondary small", onclick: queue }, icon("send"), "أرسلها من الإضافة") : null,
      thread ? external(thread, "افتح المحادثة") : profile ? external(profile, "افتح البروفايل") : null,
      h("button", { type: "button", class: "small", onclick: sent }, icon("check"), "بعتتها"),
    ),
  );
}

function trackedBadge(m: Model, id: string): HTMLElement | null {
  const item = m.tracked.find((t) => t.record.id === id);
  return item ? badge(`بتتابعها: ${OPP_STAGE_LABEL[item.stage]}`, STAGE_TONE[item.stage]) : null;
}

function actions(ctx: Ctx, m: Model, b: Brief, rerender: () => void, extra: HTMLElement | null = null): HTMLElement {
  const open = view.open === b.id;
  const tracked = ctx.store.state.opportunities[b.id];
  return h("div", { class: "play-actions" },
    h("div", { class: "row tight wrap" },
      h("button", { type: "button", class: open ? "small secondary on" : "small", "aria-expanded": String(open), onclick: () => { view.open = open ? "" : b.id; rerender(); } }, icon("pen"), open ? "سكّر الرسالة" : "اكتب الرسالة"),
      tracked ? null : h("button", { type: "button", class: "secondary small", onclick: () => { track(ctx, b); ctx.toast("انضافت لمتابعة الفرص"); rerender(); } }, icon("plus"), "تابعها"),
      extra,
      trackedBadge(m, b.id),
    ),
    open ? composer(ctx, m, b, rerender) : null,
  );
}

function personChip(ctx: Ctx, c: Contact, note: string, warm: boolean): HTMLElement {
  return h("button", { type: "button", class: `route-stop ${warm ? "warm" : "cold"}`, onclick: () => openContact(ctx, c.id) },
    avatar(ctx, c),
    h("span", { class: "route-text" },
      h("strong", { dir: "auto" }, c.fullName),
      h("small", { dir: "auto" }, roleOf(c) || note),
      h("small", { class: "route-note" }, note)));
}

function relation(c: Contact): string {
  if (isTwoWay(c)) return "بتحكوا";
  if (c.history.received > 0) return "كتبلك وما رديت";
  return c.history.sentByMe > 0 ? "بعتتله وما رد" : "أول تواصل";
}

function position(c: Contact): string {
  return c.isRecruiter ? "Recruiter" : c.isDecisionMaker ? "صاحب قرار" : "بيشتغل بالشركة";
}

function route(ctx: Ctx, p: CompanyPlay): HTMLElement {
  const me = h("span", { class: "route-stop me" }, h("span", { class: "avatar small", "aria-hidden": "true" }, icon("user")), h("span", { class: "route-text" }, h("strong", {}, "أنت")));
  const link = (warm: boolean, label: string): HTMLElement => h("span", { class: `route-link ${warm ? "warm" : "cold"}` }, h("span", { class: "route-label" }, label));
  const personWarm = isTwoWay(p.person);
  const steps: HTMLElement[] = [me, link(personWarm, relation(p.person)), personChip(ctx, p.person, personWarm ? `آخر حكي ${ago(p.person.daysSinceContact)}` : position(p.person), personWarm)];
  if (p.target) steps.push(link(false, "يعرّفك"), personChip(ctx, p.target, position(p.target), false));
  return h("div", { class: "route", role: "group", "aria-label": `طريقك لـ ${p.company.name}` }, steps);
}

function playSentence(p: CompanyPlay): string {
  const target = p.target;
  switch (p.kind) {
    case "intro": return `اطلب من ${p.person.fullName} يعرّفك على ${target?.fullName ?? ""}${target ? ` (${roleOf(target)})` : ""}.`;
    case "direct": return isTwoWay(p.person)
      ? `${p.person.fullName} (${position(p.person)}) بتحكوا مع بعض. اسأل مباشرة عن فرص ${p.company.name}.`
      : p.person.history.received > 0 ? `${p.person.fullName} (${position(p.person)}) كتبلك وما رديت. ردّ على رسالته واسأل عن فرص ${p.company.name}.`
      : `راسل ${p.person.fullName} مباشرة واسأل عن فرص ${p.company.name}.`;
    case "expand": return `اسأل ${p.person.fullName} مين المسؤول عن التوظيف بالفريق التقني.`;
  }
}

function playCard(ctx: Ctx, m: Model, p: CompanyPlay, rerender: () => void): HTMLElement {
  const b = brief(p.kind, p.id, p.person, p.target, p.company.name);
  return h("li", { class: "play", id: `play-${p.id}` },
    h("div", { class: "play-head" },
      h("div", { class: "play-title" },
        h("strong", { dir: "auto" }, p.company.name),
        badge(PLAY_LABEL[p.kind], PLAY_TONE[p.kind]),
        p.targeted ? badge("مستهدفة", "good") : h("span", { class: "muted small" }, p.company.industry)),
      external(linkedinPeopleSearch(`${p.company.name} Recruiter`), "Recruiters فيها", "small"),
    ),
    h("p", { class: "play-move" }, playSentence(p)),
    route(ctx, p),
    h("p", { class: "muted small play-why" }, p.reasons.join("، ")),
    actions(ctx, m, b, rerender),
  );
}

function signalsCard(ctx: Ctx, m: Model, rerender: () => void): HTMLElement {
  return h("section", { class: "card opp-section" },
    sectionHead("opp-signals", "message", "فرص مفتوحة بمحادثاتك", m.signals.length),
    h("p", { class: "muted small" }, "محادثات آخر 60 يوم فيها حكي عن وظيفة أو CV أو مقابلة أو ترشيح، أو صنّفها تحليل الذكاء الاصطناعي إنها فرصة. هاي أقرب شي للشغل، فابدأ فيها."),
    m.signals.length === 0
      ? h("p", { class: "empty-line" }, "ما لقيت فرص مفتوحة بمحادثات آخر شهرين. الخطط تحت بتساعدك تفتح وحدة.")
      : h("ul", { class: "signals" }, m.signals.slice(0, Math.max(view.signals, m.signals.findIndex((s) => s.id === view.open) + 1)).map((s) => {
        const b = s.contact ? brief("signal", s.id, s.contact, null, s.contact.companyClean) : null;
        return h("li", { class: s.awaitingMe ? "signal hot" : "signal", id: `play-${s.id}` },
          h("div", { class: "play-head" },
            h("div", { class: "play-title" },
              s.contact ? h("button", { type: "button", class: "link", onclick: () => openContact(ctx, s.contact!.id) }, s.name) : h("strong", {}, s.name),
              s.contact?.companyClean ? h("span", { class: "muted small", dir: "auto" }, s.contact.companyClean) : null,
              badge(s.source === "ai" ? "حسب تحليل الذكاء الاصطناعي" : "فيها كلمات عن شغل", s.source === "ai" ? "good" : ""),
              s.awaitingMe ? badge("بانتظار ردّك", "bad") : null),
            h("span", { class: "muted small" }, ago(daysBetween(s.lastAt.slice(0, 10), todayIso()))),
          ),
          s.quote ? h("blockquote", { class: "signal-quote", dir: textDir(s.quote) }, s.quote) : null,
          h("p", { class: "advice" }, h("strong", {}, "الخطوة الجاية: "), s.nextStep),
          b ? actions(ctx, m, b, rerender, h("button", { type: "button", class: "secondary small", onclick: () => openConversation(ctx, s.key) }, icon("message"), "افتح المحادثة"))
            : h("div", { class: "row tight" }, h("button", { type: "button", class: "secondary small", onclick: () => openConversation(ctx, s.key) }, icon("message"), "افتح المحادثة")),
        );
      })),
    m.signals.length > view.signals ? h("div", { class: "row tight" }, h("button", { type: "button", class: "secondary small", onclick: () => { view.signals += SIGNAL_STEP; rerender(); } }, `اعرض أكثر (${fmtNumber(m.signals.length - view.signals)})`)) : null,
  );
}

function playsCard(ctx: Ctx, m: Model, rerender: () => void): HTMLElement {
  const counts = new Map<PlayFilter, number>([["", m.plays.length]]);
  for (const p of m.plays) counts.set(p.kind, (counts.get(p.kind) ?? 0) + 1);
  const list = view.filter ? m.plays.filter((p) => p.kind === view.filter) : m.plays;
  const filters: Array<[PlayFilter, string]> = [["", "الكل"], ["intro", PLAY_LABEL.intro], ["direct", PLAY_LABEL.direct], ["expand", PLAY_LABEL.expand]];
  const hasTargets = ctx.store.state.profile.targeting.target_companies.length + ctx.store.state.profile.targeting.target_industries.length > 0;
  return h("section", { class: "card opp-section" },
    sectionHead("opp-plays", "building", "خطتك للشركات", m.plays.length, exportLinks(ctx, "company-plays", PLAY_COLUMNS, () => list)),
    h("p", { class: "muted small" }, "لكل شركة من أهدافك أو قطاعاتك، أقوى حركة ممكنة من شبكتك: إذا في حدا بتحكي معه هناك، اطلب منه يعرّفك على Recruiter أو مدير. إذا لا، راسلهم مباشرة. مرتبة حسب الأولوية."),
    m.plays.length === 0
      ? h("p", { class: "empty-line" }, hasTargets ? "ما في شركات من أهدافك بشبكتك لسا. شوف الفجوات تحت عشان تضيف ناس." : "حدد شركاتك وقطاعاتك المستهدفة بملفك عشان تطلعلك الخطط.")
      : [
        h("div", { class: "presets", role: "group", "aria-label": "نوع الحركة" }, filters.map(([k, label]) =>
          h("button", { type: "button", "aria-pressed": String(view.filter === k), onclick: () => { view.filter = k; view.shown = PLAY_STEP; rerender(); } }, label, h("span", { class: "preset-count" }, fmtNumber(counts.get(k) ?? 0))))),
        h("ul", { class: "plays" }, list.slice(0, view.shown).map((p) => playCard(ctx, m, p, rerender))),
        list.length > view.shown ? h("div", { class: "row" }, h("button", { type: "button", class: "secondary small", onclick: () => { view.shown += PLAY_STEP; rerender(); } }, `اعرض أكثر (${fmtNumber(list.length - view.shown)})`)) : null,
      ],
  );
}

function boardItem(ctx: Ctx, m: Model, item: Model["tracked"][number], rerender: () => void): HTMLElement {
  const { record, contact, stage } = item;
  const target = record.targetId ? m.byId.get(record.targetId) : undefined;
  const days = daysBetween(record.updatedAt.slice(0, 10), todayIso());
  const remove = async (): Promise<void> => {
    const hasDraft = Boolean(record.draftAr || record.draftEn);
    if (hasDraft && !(await confirmDialog({ title: "بدك تشيلها من المتابعة؟", message: "الرسالة المحفوظة معها بتنحذف كمان.", confirm: "شيلها", danger: true }))) return;
    ctx.store.update((s) => delete s.opportunities[record.id], { recompute: false });
    rerender();
  };
  const listed = [...m.plays, ...m.signals, ...m.dormant].some((x) => x.id === record.id);
  const reopen = (): void => {
    if (listed) view.open = record.id;
    const section = record.kind === "signal" ? "opp-signals" : record.kind === "reconnect" ? "opp-dormant" : "opp-plays";
    if (section === "opp-plays") {
      const index = m.plays.findIndex((p) => p.id === record.id);
      if (index >= 0) Object.assign(view, { filter: "", shown: Math.max(view.shown, index + 1) });
    }
    if (!listed) view.open = view.open === record.id ? "" : record.id;
    rerender();
    if (!listed) return;
    requestAnimationFrame(() => document.getElementById(`play-${record.id}`)?.scrollIntoView({ block: "center" }) ?? document.getElementById(section)?.scrollIntoView());
  };
  return h("li", { class: "stage-item" },
    h("div", { class: "stage-top" }, badge(PLAY_LABEL[record.kind], PLAY_TONE[record.kind]), h("span", { class: "muted small" }, days <= 0 ? "اليوم" : ago(days)),
      h("button", { type: "button", class: "icon-btn", title: "شيلها من المتابعة", "aria-label": `شيل ${record.title} من المتابعة`, onclick: () => void remove() }, icon("trash"))),
    h("strong", { class: "stage-title", dir: "auto" }, record.title),
    h("span", { class: "muted small", dir: "auto" }, [record.company, target ? `الهدف: ${target.fullName}` : ""].filter(Boolean).join("، ")),
    contact ? null : h("span", { class: "error-text small" }, "الشخص مش موجود ببياناتك هلأ"),
    h("div", { class: "row tight wrap stage-tools" },
      select(OPP_STAGES.map((s): [string, string] => [s, OPP_STAGE_LABEL[s]]), stage, (v) => { setStage(ctx, record, v as OppStage); rerender(); }, { "aria-label": `مرحلة ${record.title}` }),
      contact ? h("button", { type: "button", class: "link", onclick: reopen }, "الرسالة") : null,
    ),
    contact && !listed && view.open === record.id ? composer(ctx, m, { id: record.id, kind: record.kind === "intro" && !target ? "expand" : record.kind, person: contact, target: target ?? null, company: record.company, title: record.title }, rerender) : null,
  );
}

function boardCard(ctx: Ctx, m: Model, rerender: () => void): HTMLElement {
  const active = m.tracked.filter((t) => t.stage !== "closed");
  const closed = m.tracked.filter((t) => t.stage === "closed");
  return h("section", { class: "card opp-section" },
    sectionHead("opp-board", "check", "متابعة الفرص", active.length),
    h("p", { class: "muted small" }, "كل حركة بتختارها بتنحفظ هون. المرحلة بتتقدّم لحالها من المزامنة: لما تبعت بتصير «تواصلت»، ولما يردّوا بتصير «ردّوا». المقابلة أو الترشيح حطها بإيدك، وبتنعكس على قمع التواصل بصفحة اليوم."),
    m.tracked.length === 0
      ? h("p", { class: "empty-line" }, "لسا ما في فرص بتتابعها. اضغط «تابعها» أو «بعتتها» على أي حركة تحت أو فوق.")
      : [
        h("div", { class: "stage-board" }, BOARD_STAGES.map((stage) => {
          const items = active.filter((t) => t.stage === stage);
          return h("section", { class: `stage-col ${stage}`, "aria-label": OPP_STAGE_LABEL[stage] },
            h("h3", {}, OPP_STAGE_LABEL[stage], h("span", { class: "count-pill" }, fmtNumber(items.length))),
            items.length === 0 ? h("p", { class: "muted small stage-empty" }, "فاضية") : h("ul", { class: "stage-list" }, items.map((t) => boardItem(ctx, m, t, rerender))));
        })),
        closed.length > 0 ? h("div", { class: "row" },
          h("button", { type: "button", class: "link", "aria-expanded": String(view.closed), onclick: () => { view.closed = !view.closed; rerender(); } }, view.closed ? "خبّي اللي انتهت" : `اعرض اللي انتهت (${fmtNumber(closed.length)})`)) : null,
        view.closed && closed.length > 0 ? h("ul", { class: "stage-list closed" }, closed.map((t) => boardItem(ctx, m, t, rerender))) : null,
      ],
  );
}

function dormantCard(ctx: Ctx, m: Model, rerender: () => void): HTMLElement {
  return h("section", { class: "card opp-section" },
    sectionHead("opp-dormant", "refresh", "علاقات نايمة بتستاهل ترجعلها", m.dormant.length),
    h("p", { class: "muted small" }, "ناس مهمين (أولوية A أو B أو Recruiters) كان بينكم حكي من الطرفين، وانقطع من أكثر من 3 شهور. علاقة قديمة أسهل بكثير من بداية جديدة."),
    m.dormant.length === 0
      ? h("p", { class: "empty-line" }, "ما في علاقات مهمة نايمة. ممتاز.")
      : h("ul", { class: "dormant" }, m.dormant.slice(0, Math.max(view.dormant, m.dormant.findIndex((d) => d.id === view.open) + 1)).map((d) => {
        const c = d.contact;
        const b = brief("reconnect", d.id, c, null, c.companyClean);
        return h("li", { class: "dormant-item", id: `play-${d.id}` },
          h("button", { type: "button", class: "task-main", onclick: () => openContact(ctx, c.id) },
            avatar(ctx, c),
            h("span", { class: "task-text" },
              h("span", { class: "task-name" }, c.fullName, h("span", { class: `badge bucket-${c.bucket}` }, c.bucket), c.isRecruiter ? badge("Recruiter", "") : null),
              h("span", { class: "task-sub", dir: "auto" }, [roleOf(c), c.companyClean].filter(Boolean).join("، ")),
              h("span", { class: "task-note" }, `آخر حكي ${ago(c.daysSinceContact)}`, d.lastText ? h("span", { dir: textDir(d.lastText) }, ` «${d.lastText.slice(0, 110)}${d.lastText.length > 110 ? "…" : ""}»`) : null))),
          actions(ctx, m, b, rerender),
        );
      })),
    m.dormant.length > view.dormant ? h("div", { class: "row tight" }, h("button", { type: "button", class: "secondary small", onclick: () => { view.dormant += DORMANT_STEP; rerender(); } }, `اعرض أكثر (${fmtNumber(m.dormant.length - view.dormant)})`)) : null,
  );
}

function meter(count: number): HTMLElement {
  const filled = Math.min(count, WEAK_BELOW);
  return h("span", { class: "seg-meter", role: "img", "aria-label": `${fmtNumber(count)} من ${WEAK_BELOW} على الأقل` },
    Array.from({ length: WEAK_BELOW }, (_, i) => h("span", { class: i < filled ? "on" : "" })));
}

function need(label: string, value: string, ok: boolean): HTMLElement {
  return h("span", { class: `need ${ok ? "ok" : "miss"}` }, h("span", { "aria-hidden": "true" }, ok ? "✓" : "✕"), h("span", {}, label), h("bdi", {}, value));
}

function gapRow(ctx: Ctx, g: Gap): HTMLElement {
  const hr = g.kind === "function" && g.target === "HR & Recruiting";
  const showRecruiter = g.kind !== "function" || hr;
  return h("li", { class: `gap-row ${g.level}` },
    h("div", { class: "gap-main" },
      h("div", { class: "gap-name" }, badge(GAP_LEVEL_LABEL[g.level], g.level === "none" ? "bad" : g.level === "weak" ? "warn" : "good"), h("strong", { dir: "auto" }, g.target), h("span", { class: "muted small" }, GAP_KIND_LABEL[g.kind])),
      h("div", { class: "gap-needs" },
        h("span", { class: `need ${g.contacts >= WEAK_BELOW ? "ok" : "miss"}` }, meter(g.contacts), h("bdi", {}, `${fmtNumber(g.contacts)} شخص`)),
        showRecruiter && !hr ? need("Recruiter", fmtNumber(g.recruiters), g.recruiters > 0) : null,
        hr ? null : need("مدير بالمجال", fmtNumber(g.decisionMakers), g.decisionMakers > 0),
        g.warm > 0 ? h("span", { class: "need ok" }, h("bdi", {}, `${fmtNumber(g.warm)} بتحكي معهم`)) : null,
        g.added30 > 0 ? h("span", { class: "need grow" }, h("bdi", {}, `+${fmtNumber(g.added30)} آخر 30 يوم`)) : null,
      ),
      h("p", { class: "small gap-advice" }, g.advice),
    ),
    h("div", { class: "row tight wrap gap-actions" },
      showRecruiter && (g.needs.includes("recruiter") || g.needs.includes("people") || hr) ? external(g.recruiterSearch, "دوّر على Recruiters") : null,
      !hr && (g.needs.includes("manager") || g.needs.includes("people")) ? external(g.managerSearch, "دوّر على مدراء") : null,
      g.best ? h("button", { type: "button", class: "secondary small", onclick: () => openContact(ctx, g.best!.id) }, `ابدأ بـ ${g.best.fullName}`) : null,
    ),
  );
}

function gapsCard(ctx: Ctx, m: Model): HTMLElement {
  const open = m.gaps.filter((g) => g.level !== "ok");
  const ok = m.gaps.filter((g) => g.level === "ok");
  if (m.gaps.length === 0) {
    return h("section", { class: "card opp-section" },
      sectionHead("opp-gaps", "target", "فجوات أهدافك", null),
      h("p", { class: "empty-line" }, "حدد القطاعات والتخصصات والشركات المستهدفة بصفحة ملفي وأهدافي، وبعدها بتطلعلك الفجوات وكيف تسدها."),
      h("div", { class: "row" }, h("button", { type: "button", onclick: () => ctx.go("profile") }, "روح لملفي وأهدافي")));
  }
  return h("section", { class: "card opp-section" },
    sectionHead("opp-gaps", "target", "فجوات أهدافك وكيف تسدها", open.length, exportLinks(ctx, "network-gaps", GAP_COLUMNS, () => m.gaps)),
    h("p", { class: "muted small" }, "لكل هدف: كم شخص بتعرف (5 على الأقل عشان يكون في أكثر من مدخل)، وهل في Recruiter ومدير بمجالك. البحث جاهز بالمسمى والمدينة، والرقم الأخضر بيقيس كم انضاف آخر 30 يوم عشان تشوف الفجوة عم تسكر."),
    open.length === 0 ? h("p", { class: "empty-line" }, "كل أهدافك فيها ناس كفاية و Recruiters ومدراء.") : h("ul", { class: "gap-rows" }, open.map((g) => gapRow(ctx, g))),
    ok.length > 0 ? h("details", { class: "gap-ok" }, h("summary", {}, `أهداف تغطيتها منيحة (${fmtNumber(ok.length)})`), h("ul", { class: "gap-rows" }, ok.map((g) => gapRow(ctx, g)))) : null,
  );
}

function planCard(ctx: Ctx, m: Model): HTMLElement {
  const state = ctx.store.state;
  const result = state.ai.suggestions;
  const run = async (): Promise<void> => {
    const { contacts, companies } = ctx.store.analysis;
    const out = await runAi(ctx, "الذكاء الاصطناعي بيجهّز خطة الأسبوع…", (cfg) => suggestNetworkMoves(state.profile, contacts, companies, { gaps: m.gaps, plays: m.plays, dormant: m.dormant, signals: m.signals }, cfg));
    if (out) ctx.store.update((s) => (s.ai.suggestions = out), { recompute: false });
  };
  const location = state.profile.me.location.split(",")[0]?.trim() ?? "";
  return h("section", { class: "card opp-section" },
    sectionHead("opp-plan", "spark", "خطة الأسبوع بالذكاء الاصطناعي", null,
      h("button", { type: "button", class: result ? "secondary" : "", onclick: () => void run() }, icon("spark"), result ? "جهّز خطة جديدة" : "جهّز خطة الأسبوع")),
    h("p", { class: "muted small" }, "بياخد الفرص والخطط والفجوات اللي فوق، وبرتبلك 5 خطوات بأسماء حقيقية، وبيقترح شركات من برا شبكتك. بيتبعت لـ OpenAI: ملفك وأهدافك، وأسماء ومسميات الأشخاص اللي بالخطط (بدون رسائلهم)، وأرقام شبكتك."),
    result ? h("div", { class: "ai-suggestions" },
      h("p", { class: "muted small" }, `آخر خطة: ${localStamp(result.generatedAt)}، ${result.model}`),
      result.actions.length > 0 ? h("ol", { class: "plan-steps" }, result.actions.map((a) => h("li", { dir: "auto" }, a))) : null,
      result.companies.length > 0 ? h("div", {}, h("h3", {}, "شركات برا شبكتك"), h("ul", { class: "suggest-list" }, result.companies.map((s) => h("li", {},
        h("strong", { dir: "auto" }, s.name), " ", h("span", { class: "muted" }, s.why),
        h("div", { class: "row tight wrap small" },
          external(linkedinCompanySearch(s.name), "الشركة على LinkedIn", "small"),
          ...s.roles.map((role) => external(linkedinPeopleSearch(`${role} ${s.name}`), role, "small")),
        ),
      )))) : null,
      result.people.length > 0 ? h("div", {}, h("h3", {}, "مين تضيف"), h("ul", { class: "suggest-list" }, result.people.map((p) => h("li", {},
        h("strong", { dir: "auto" }, p.title), " ", h("span", { class: "muted" }, p.why), " ",
        external(linkedinPeopleSearch([p.title, location].filter(Boolean).join(" ")), "ابحث", "small"),
      )))) : null,
    ) : h("p", { class: "empty-line" }, "اضغط الزر عشان تطلعلك 5 خطوات لهالأسبوع مبنية على شبكتك الحقيقية."),
  );
}

function jump(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}

function summary(m: Model): HTMLElement {
  const active = m.tracked.filter((t) => t.stage !== "closed");
  const intro = m.plays.filter((p) => p.kind === "intro").length;
  const waiting = m.signals.filter((s) => s.awaitingMe).length;
  const open = m.gaps.filter((g) => g.level !== "ok");
  const tile = (id: string, label: string, value: number, note: string, tone = ""): HTMLElement =>
    h("button", { type: "button", class: `kpi pulse clickable ${tone}`, onclick: () => jump(id) }, h("span", { class: "pulse-label" }, label), h("strong", {}, fmtNumber(value)), h("small", {}, note));
  return h("div", { class: "kpis opp-summary" },
    tile("opp-signals", "فرص بمحادثاتك", m.signals.length, waiting > 0 ? `${fmtNumber(waiting)} بستنوا ردّك` : "بآخر 60 يوم", waiting > 0 ? "hot" : ""),
    tile("opp-plays", "خطط شركات", m.plays.length, intro > 0 ? `${fmtNumber(intro)} فيها حدا بيعرّفك` : "تواصل مباشر أو توسيع"),
    tile("opp-board", "بتتابعها", active.length, active.length > 0 ? `${fmtNumber(active.filter((t) => t.stage === "replied" || t.stage === "meeting").length)} ردّوا أو أكثر` : "اختار حركة وابدأ"),
    tile("opp-dormant", "علاقات نايمة", m.dormant.length, "مهمين وانقطع الحكي"),
    tile("opp-gaps", "أهداف ناقصة", open.length, m.gaps.length > 0 ? `من ${fmtNumber(m.gaps.length)} هدف` : "حدد أهدافك", open.some((g) => g.level === "none") ? "warn" : ""),
  );
}

export function renderOpportunities(ctx: Ctx, rerender: () => void): HTMLElement {
  if (!ctx.store.hasData) return noData(ctx);
  const m = buildModel(ctx);
  return h("div", { class: "view opportunities" },
    summary(m),
    signalsCard(ctx, m, rerender),
    playsCard(ctx, m, rerender),
    boardCard(ctx, m, rerender),
    dormantCard(ctx, m, rerender),
    gapsCard(ctx, m),
    planCard(ctx, m),
  );
}
