import { generateMessages, generateTemplate, templateKey } from "../../ai/features";
import { FUNCTION_LABELS, INDUSTRY_LABELS } from "../../core/classify";
import { STAGE_LABEL, STAGES } from "../../core/conversation";
import { conversationIndex } from "../../core/conversations";
import { localStamp, todayIso } from "../../core/dates";
import { awaitingThem } from "../../core/history";
import { joinedRecently, repliesDue, repliesStale } from "../../core/insights";
import { followUpDue, worthStarting } from "../../core/opportunities";
import { MAX_BATCH, MESSAGE_SOURCES, messageFor, type MessageSource } from "../../core/outreach";
import { newTracking } from "../../core/pipeline";
import { sentDate } from "../../core/tracking";
import { canMessage } from "../../core/sendQueue";
import { contactMatches, searchTerms } from "../../core/search";
import { hasTag, normalizeTags, tagCounts } from "../../core/tags";
import { TEMPLATE_IDS, TEMPLATE_LABEL, TEMPLATES_WITH_JOB, TemplateBuilder, type TemplateId } from "../../core/templates";
import type { CompanyRow, Contact, ConversationAnalysis, MessageSet, StoredMessage, Tracking } from "../../core/types";
import { CONTACT_EXPORT_COLUMNS } from "../../io/excel";
import { ago, avatar, awaitingMe, badge, exportLinks, linkedinLinks, MODE_AR, noData, runAi, STATUS_AR, statusBadge, STATUSES, type Ctx } from "../context";
import { afterPress } from "../afterPress";
import { analysisSection, messageBlock, textDir } from "../analysis";
import { confirmDialog } from "../confirm";
import { field, fmtNumber, h, keepTabInside, liveCount, replace, select, tabList, tabPanel, textArea, textInput } from "../dom";
import { icon } from "../icons";
import { queueMessages } from "./outreach";

const PAGE_SIZE = 50;
const THREAD_SIZE = 30;
const OLDEST_SEND = "2003-05-05";

type SortKey = "score" | "fullName" | "companyClean" | "seniorityRank" | "daysSinceContact";
type FilterKey = "bucket" | "mode" | "status" | "fn" | "industry" | "tag" | "stage";
type Tab = "overview" | "thread" | "messages" | "track";
export type Preset = "" | "reply" | "stale" | "follow_up" | "waiting" | "start" | "new";

const PRESETS: Array<[Preset, string]> = [
  ["", "الكل"],
  ["reply", "بدهم رد منك"],
  ["follow_up", "وقت متابعتهم"],
  ["start", "أولوية عالية ابدأ معهم"],
  ["waiting", "بانتظار ردهم"],
  ["stale", "رسائل أقدم من شهر"],
  ["new", "جداد بآخر 30 يوم"],
];

const SORTS: Array<[SortKey, string]> = [
  ["score", "الأولوية"],
  ["daysSinceContact", "آخر تواصل"],
  ["fullName", "الاسم"],
  ["companyClean", "الشركة"],
  ["seniorityRank", "المستوى"],
];

type CompanyFilter = Pick<CompanyRow, "key" | "name">;

const REPLIED: Array<[string, string]> = [["", "—"], ["Yes", "نعم"], ["No", "لا"], ["Pending", "بانتظار"]];

const view = {
  q: "",
  company: null as CompanyFilter | null,
  preset: "" as Preset,
  bucket: "",
  mode: "",
  status: "",
  fn: "",
  industry: "",
  tag: "",
  stage: "",
  more: false,
  sort: "score" as SortKey,
  desc: true,
  page: 0,
  picked: new Set<string>(),
  selected: "",
  tab: "overview" as Tab,
  variant: "rules" as "rules" | "ai",
  source: "message_ar" as MessageSource,
  template: "referral" as TemplateId,
  templateRules: false,
  jobTitle: "",
  jobLink: "",
  bulkTag: "",
  drawerKey: "",
  drawerTop: 0,
};

let walk: string[] = [];
let redraw: (() => void) | null = null;

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !view.selected || !redraw || !document.querySelector(".drawer") || document.querySelector("dialog[open]")) return;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  closeDrawer(redraw);
});

function closeDrawer(rerender: () => void): void {
  const id = view.selected;
  view.selected = "";
  rerender();
  document.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}

function inPreset(c: Contact): boolean {
  switch (view.preset) {
    case "reply": return repliesDue(c);
    case "stale": return repliesStale(c);
    case "follow_up": return followUpDue(c);
    case "waiting": return awaitingThem(c);
    case "start": return worthStarting(c);
    case "new": return joinedRecently(c, todayIso());
    default: return true;
  }
}

function matches(c: Contact, analyses: Record<string, ConversationAnalysis>, terms: string[]): boolean {
  if (view.company && !c.companyKeys.includes(view.company.key)) return false;
  if (view.bucket && c.bucket !== view.bucket) return false;
  if (view.mode && c.mode !== view.mode) return false;
  if (view.status && c.tracking.status !== view.status) return false;
  if (view.fn && c.function !== view.fn) return false;
  if (view.industry && c.industry !== view.industry) return false;
  if (view.tag && !hasTag(c, view.tag)) return false;
  if (view.stage && analyses[c.id]?.stage !== view.stage) return false;
  return contactMatches(c, terms);
}

export function sortContacts(list: Contact[], key: SortKey, desc: boolean): Contact[] {
  const dir = desc ? -1 : 1;
  return [...list].sort((a, b) => {
    const x = a[key];
    const y = b[key];
    if (x === y) return a.idx - b.idx;
    if (x === null || x === "") return 1;
    if (y === null || y === "") return -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * dir;
  });
}

function setSort(key: SortKey): void {
  if (view.sort === key) view.desc = !view.desc;
  else {
    view.sort = key;
    view.desc = key === "score" || key === "seniorityRank";
  }
  view.page = 0;
}

export function splitTags(value: string): string[] {
  return value.split(/[,،]/).map((v) => v.trim()).filter(Boolean);
}

const QUIET = { recompute: false, emit: false };

function patchTracking(ctx: Ctx, c: Contact, patch: Partial<Tracking>, options: { recompute?: boolean; emit?: boolean } = {}): void {
  ctx.store.update((s) => {
    const next = { ...newTracking(), ...s.tracking[c.id], ...patch };
    s.tracking[c.id] = next;
    c.tracking = next;
  }, options);
}

function setStatus(ctx: Ctx, c: Contact, status: string): void {
  patchTracking(ctx, c, { status, dateSent: sentDate(c.tracking, status, todayIso()) });
}

function statusSelect(ctx: Ctx, c: Contact): HTMLSelectElement {
  return select(STATUSES.map((s): [string, string] => [s, STATUS_AR[s] ?? s]), c.tracking.status, (v) => setStatus(ctx, c, v), { "aria-label": "حالة المتابعة" });
}

function tagEditor(ctx: Ctx, c: Contact): HTMLElement {
  const input = h("input", { type: "text", list: "known-tags", placeholder: "وسم جديد ثم Enter", "aria-label": "وسم جديد" });
  const save = (tags: string[]): void => {
    patchTracking(ctx, c, { tags: normalizeTags(tags) }, { recompute: false });
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".tag-editor input")?.focus());
  };
  const add = (): void => {
    const values = splitTags(input.value);
    if (values.length > 0) save([...c.tracking.tags, ...values]);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== "," && e.key !== "،") return;
    e.preventDefault();
    add();
  });
  return h("div", { class: "tag-editor" },
    c.tracking.tags.map((t) => h("span", { class: "chip" }, t,
      h("button", { type: "button", class: "chip-x", "aria-label": `شيل الوسم ${t}`, onclick: () => save(c.tracking.tags.filter((x) => x !== t)) }, icon("close")))),
    input,
    h("button", { type: "button", class: "link", onclick: add }, "إضافة"),
  );
}

function conversationOf(ctx: Ctx, c: Contact): StoredMessage[] {
  return conversationIndex(ctx.store.state.dataset).of(c);
}

function section(title: string, ...children: Array<Node | string | null | false>): HTMLElement {
  return h("section", { class: "panel-section" }, h("h3", {}, title), ...children);
}

function templateSection(ctx: Ctx, c: Contact, rerender: () => void): HTMLElement {
  const id = view.template;
  const extra = { jobTitle: view.jobTitle, jobLink: view.jobLink };
  const ai = ctx.store.state.ai.templates[templateKey(c.id, id)];
  const showAi = Boolean(ai) && !view.templateRules;
  const text = showAi && ai ? ai : new TemplateBuilder(ctx.store.state.profile).build(id, c, extra);
  const limit = ctx.store.state.profile.messaging.message_char_limit;
  const write = async (): Promise<void> => {
    const result = await runAi(ctx, "كتابة القالب بالذكاء الاصطناعي…", (cfg) => generateTemplate(c, ctx.store.state.profile, conversationOf(ctx, c), id, extra, cfg));
    if (!result) return;
    view.templateRules = false;
    ctx.store.update((s) => (s.ai.templates[templateKey(c.id, id)] = result), { recompute: false });
  };
  return section("قوالب حسب الهدف",
    h("div", { class: "row tight wrap" },
      select(TEMPLATE_IDS.map((t): [string, string] => [t, TEMPLATE_LABEL[t]]), id, (v) => { view.template = v as TemplateId; view.templateRules = false; rerender(); }, { "aria-label": "القالب" }),
      h("button", { type: "button", class: "secondary small", onclick: () => void write() }, icon("spark"), ai ? "إعادة كتابة بـ AI" : "اكتب بـ AI"),
      ai ? h("button", { type: "button", class: "link", onclick: () => { view.templateRules = !view.templateRules; rerender(); } }, showAi ? "شوف نسخة القواعد" : "شوف نسخة AI") : null,
    ),
    TEMPLATES_WITH_JOB.has(id) ? h("div", { class: "form-grid" },
      field("الوظيفة (اختياري)", textInput(view.jobTitle, (v) => { view.jobTitle = v.trim(); afterPress(rerender); }, { placeholder: ctx.store.state.profile.me.target_roles[0] ?? "" })),
      field("رابط الوظيفة (اختياري)", textInput(view.jobLink, (v) => { view.jobLink = v.trim(); afterPress(rerender); }, { type: "url", dir: "ltr", placeholder: "https://" })),
    ) : null,
    h("p", { class: "muted small" }, showAi && ai ? `مكتوبة بـ AI (${ai.model})` : "مكتوبة من القواعد، من بروفايلك وبروفايل الشخص"),
    messageBlock("عربي", text.ar, limit, () => queueMessages(ctx, [{ contact: c, text: text.ar }])),
    messageBlock("English", text.en, limit, () => queueMessages(ctx, [{ contact: c, text: text.en }])),
  );
}

function threadList(messages: StoredMessage[], name: string): HTMLElement {
  return h("ol", { class: "thread" }, messages.map((m) => h("li", { class: m.outgoing ? "out" : "in" },
    h("span", { class: "thread-meta" }, m.outgoing ? "أنا" : name.split(/\s+/)[0] ?? name, " · ", localStamp(m.at)),
    h("span", { class: "thread-text", dir: textDir(m.content) }, m.content || "—"),
  )));
}

function facts(rows: Array<[string, string]>): HTMLElement {
  return h("dl", { class: "facts" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v ? h("bdi", {}, v) : "—")]));
}

function overviewTab(ctx: Ctx, c: Contact, history: StoredMessage[]): HTMLElement[] {
  const last = history[history.length - 1];
  const nextStep = textInput(c.tracking.nextStep, (v) => patchTracking(ctx, c, { nextStep: v }, QUIET), { placeholder: "مثلًا: ابعتله السيرة الذاتية", "aria-label": "الخطوة الجاية" });
  return [
    h("p", { class: "advice" }, c.outreachAdviceAr),
    section("المتابعة السريعة",
      h("div", { class: "form-grid" }, field("الحالة", statusSelect(ctx, c)), field("الخطوة الجاية", nextStep)),
    ),
    last ? section("آخر رسالة",
      h("div", { class: last.outgoing ? "last-msg out" : "last-msg in" },
        h("span", { class: "thread-meta" }, last.outgoing ? "منك" : "منه", " · ", ago(c.daysSinceContact)),
        h("p", { dir: textDir(last.content) }, last.content || "—"),
      ),
      h("button", { type: "button", class: "link", onclick: () => { view.tab = "thread"; redraw?.(); } }, `شوف المحادثة كاملة (${fmtNumber(history.length)})`),
    ) : null,
    section("معلومات",
      facts([
        ["المنصب", c.positionClean],
        ["الشركة", c.companies.join("، ")],
        ["المستوى", c.seniority],
        ["التخصص", c.function],
        ["القطاع", c.industry],
        ["الدولة", c.country === "Unknown" ? "" : c.country],
        ["الإيميل", c.email],
        ["صرتوا أصحاب", c.connectedDate ?? ""],
        ["الرسائل", `بعتت ${fmtNumber(c.history.sentByMe)} · وصلني ${fmtNumber(c.history.received)}`],
        ["آخر تواصل", c.history.lastContact ? `${c.history.lastContact.slice(0, 10)} (${ago(c.daysSinceContact)})` : ""],
      ]),
      h("details", {}, h("summary", {}, "ليش هاي الأولوية؟"), facts([["النقاط", c.scoreBreakdown], ["الدليل", c.evidence]])),
    ),
  ].filter((n): n is HTMLElement => n !== null);
}

function messagesTab(ctx: Ctx, c: Contact, rerender: () => void): HTMLElement[] {
  const limits = ctx.store.state.profile.messaging;
  const variant = view.variant === "ai" && c.ai ? "ai" : "rules";
  const set: MessageSet = variant === "ai" && c.ai ? c.ai : c;
  const generate = async (): Promise<void> => {
    const result = await runAi(ctx, "كتابة رسائل بالذكاء الاصطناعي…", (cfg) => generateMessages(c, ctx.store.state.profile, conversationOf(ctx, c), cfg));
    if (!result) return;
    view.variant = "ai";
    ctx.store.update((s) => (s.ai.messages[c.id] = result));
  };
  const queue = (text: string) => () => queueMessages(ctx, [{ contact: c, text }]);
  return [
    h("div", { class: "row tight wrap" },
      h("div", { class: "segmented", role: "group", "aria-label": "مصدر الرسائل" },
        h("button", { type: "button", "aria-pressed": String(variant === "rules"), onclick: () => { view.variant = "rules"; rerender(); } }, "من القواعد"),
        h("button", { type: "button", "aria-pressed": String(variant === "ai"), disabled: !c.ai, onclick: () => { view.variant = "ai"; rerender(); } }, "من AI"),
      ),
      h("button", { type: "button", class: "secondary small", onclick: () => void generate() }, icon("spark"), c.ai ? "إعادة كتابة بـ AI" : "اكتب بـ AI"),
    ),
    section("الرسالة الكاملة",
      messageBlock("عربي", set.message_ar, limits.message_char_limit, queue(set.message_ar)),
      messageBlock("English", set.message_en, limits.message_char_limit, queue(set.message_en)),
    ),
    section("المتابعة",
      messageBlock("عربي", set.followup_ar, undefined, queue(set.followup_ar)),
      messageBlock("English", set.followup_en, undefined, queue(set.followup_en)),
    ),
    section("نوت قصيرة مع طلب التواصل",
      messageBlock("عربي", set.note_ar, limits.note_char_limit),
      messageBlock("English", set.note_en, limits.note_char_limit),
    ),
    templateSection(ctx, c, rerender),
  ];
}

function trackTab(ctx: Ctx, c: Contact): HTMLElement[] {
  const set = (patch: Partial<Tracking>): void => patchTracking(ctx, c, patch);
  const date = h("input", { type: "date", value: c.tracking.dateSent, min: OLDEST_SEND, max: todayIso(), "aria-label": "تاريخ الإرسال" });
  date.addEventListener("change", () => {
    if (date.validity.valid) set({ dateSent: date.value });
  });
  return [h("div", { class: "form-grid" },
    field("الحالة", statusSelect(ctx, c)),
    field("تاريخ الإرسال", h("div", { class: "row tight" }, date, h("button", { type: "button", class: "link", onclick: () => set({ dateSent: todayIso() }) }, "اليوم"))),
    field("ردّ؟", select(REPLIED, c.tracking.replied, (v) => set({ replied: v }))),
    field("الخطوة الجاية", textInput(c.tracking.nextStep, (v) => patchTracking(ctx, c, { nextStep: v }, QUIET))),
    h("div", { class: "wide" }, field("الوسوم", tagEditor(ctx, c))),
    h("div", { class: "wide" }, field("ملاحظات", textArea(c.tracking.notes, (v) => patchTracking(ctx, c, { notes: v }, QUIET), { rows: 4 }))),
  )];
}

function drawer(ctx: Ctx, c: Contact, rerender: () => void): HTMLElement {
  const history = conversationOf(ctx, c);
  const close = (): void => closeDrawer(rerender);
  const at = walk.indexOf(c.id);
  const step = (delta: number): void => {
    const next = walk[at + delta];
    if (!next) return;
    view.selected = next;
    rerender();
  };
  const tabs: Array<[Tab, string]> = [["overview", "نظرة عامة"], ["thread", `المحادثة${history.length ? ` (${fmtNumber(history.length)})` : ""}`], ["messages", "الرسائل"], ["track", "المتابعة"]];
  const body = (() => {
    switch (view.tab) {
      case "thread": return history.length === 0
        ? [h("p", { class: "empty-line" }, "ما في رسائل بينكم لسا. شوف تبويب الرسائل لتبلش.")]
        : [history.length > THREAD_SIZE ? h("p", { class: "muted small" }, `آخر ${THREAD_SIZE} رسالة من ${fmtNumber(history.length)}`) : null, threadList(history.slice(-THREAD_SIZE), c.fullName), analysisSection(ctx, { key: c.id, partner: c, contact: c, history })];
      case "messages": return messagesTab(ctx, c, rerender);
      case "track": return trackTab(ctx, c);
      default: return overviewTab(ctx, c, history);
    }
  })();
  const set: MessageSet = view.variant === "ai" && c.ai ? c.ai : c;
  const primaryText = c.mode === "nudge" ? set.followup_ar : set.message_ar;

  const panelBody = tabPanel("drawer", view.tab, "drawer-body", body);
  const panel = h("div", { class: "drawer", role: "dialog", "aria-modal": "true", "aria-labelledby": "drawer-title", tabindex: -1 },
    h("header", { class: "drawer-head" },
      h("div", { class: "drawer-top" },
        h("div", { class: "person" }, avatar(ctx, c, "large"),
          h("div", { class: "person-text" },
            h("h2", { id: "drawer-title" }, c.fullName),
            h("p", { class: "muted", dir: "auto" }, [c.positionPrimary || c.positionClean, c.companyClean].filter(Boolean).join(" · ")),
          )),
        h("div", { class: "drawer-nav" },
          h("button", { type: "button", class: "icon-btn", disabled: at <= 0, "aria-label": "الشخص السابق", title: "السابق", onclick: () => step(-1) }, "›"),
          h("button", { type: "button", class: "icon-btn", disabled: at < 0 || at >= walk.length - 1, "aria-label": "الشخص التالي", title: "التالي", onclick: () => step(1) }, "‹"),
          h("button", { type: "button", class: "icon-btn", "aria-label": "إغلاق", title: "إغلاق (Esc)", onclick: close }, icon("close")),
        ),
      ),
      h("div", { class: "row tight wrap" },
        badge(`أولوية ${c.bucket} · ${c.score}`, `bucket-${c.bucket}`),
        badge(MODE_AR[c.mode] ?? c.mode, `mode-${c.mode}`),
        statusBadge(c.tracking.status),
        c.archetypeLabel ? badge(c.archetypeLabel) : null,
        awaitingMe(c) ? badge("بستنى ردك", "bad") : null,
      ),
      h("div", { class: "row tight wrap" },
        canMessage(c) && primaryText.trim() ? h("button", { type: "button", class: "small", onclick: () => queueMessages(ctx, [{ contact: c, text: primaryText }]) }, icon("send"), c.mode === "nudge" ? "جهّز متابعة" : "جهّز رسالة") : null,
        linkedinLinks(ctx, c),
      ),
      tabList("drawer", "تفاصيل الشخص", tabs.map(([id, label]) => ({ id, label })), view.tab, (id) => { view.tab = id as typeof view.tab; rerender(); }, { class: "drawer-tabs" }),
    ),
    panelBody,
  );
  keepTabInside(panel);
  const key = `${c.id}|${view.tab}`;
  if (view.drawerKey.startsWith(`${c.id}|`)) panel.style.animation = "none";
  if (view.drawerKey !== key) view.drawerTop = 0;
  view.drawerKey = key;
  panelBody.addEventListener("scroll", () => (view.drawerTop = panelBody.scrollTop));
  queueMicrotask(() => (panelBody.scrollTop = view.drawerTop));
  requestAnimationFrame(() => {
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
  });
  return h("div", { class: "drawer-layer" }, h("div", { class: "drawer-backdrop", onclick: close }), panel);
}

export function closeContact(): void {
  walk = [];
  view.selected = "";
}

export function openContact(ctx: Ctx, id: string): void {
  walk = [];
  view.selected = id;
  view.tab = "overview";
  ctx.go("contacts");
}

export function showCompany(ctx: Ctx, company: CompanyFilter): void {
  showContacts(ctx, "", { key: company.key, name: company.name });
}

export function showContacts(ctx: Ctx, preset: Preset, company: CompanyFilter | null = null): void {
  Object.assign(view, { preset, q: "", company, bucket: "", mode: "", status: "", fn: "", industry: "", tag: "", stage: "", page: 0, selected: "" });
  view.picked.clear();
  if (preset === "reply" || preset === "stale" || preset === "waiting") Object.assign(view, { sort: "daysSinceContact", desc: false });
  else Object.assign(view, { sort: "score", desc: true });
  ctx.go("contacts");
}

export function renderContacts(ctx: Ctx, rerender: () => void): HTMLElement {
  redraw = rerender;
  if (!ctx.store.hasData) return noData(ctx);
  const all = ctx.store.analysis.contacts;
  const tags = tagCounts(all);
  const hasAnalyses = Object.keys(ctx.store.state.ai.analyses).length > 0;
  const host = h("div", { class: "table-host" });
  const presetsHost = h("div", { class: "presets", role: "group", "aria-label": "عرض سريع" });
  const chipsHost = h("div", { class: "active-filters" });
  const bulkHost = h("div", { class: "bulk" });
  const count = liveCount();

  const filterNames: Record<FilterKey, [string, Record<string, string>?]> = {
    bucket: ["الأولوية"],
    mode: ["التواصل", MODE_AR],
    status: ["المتابعة", STATUS_AR],
    fn: ["التخصص"],
    industry: ["القطاع"],
    tag: ["الوسم"],
    stage: ["المحادثة", STAGE_LABEL],
  };

  const drawPresets = (matching: Contact[]): void => {
    const counts = new Map<Preset, number>();
    const current = view.preset;
    for (const [p] of PRESETS) {
      view.preset = p;
      counts.set(p, matching.filter(inPreset).length);
    }
    view.preset = current;
    replace(presetsHost, PRESETS.map(([p, label]) =>
      h("button", { type: "button", "data-key": p || "all", "aria-pressed": String(view.preset === p), class: p === "reply" && (counts.get(p) ?? 0) > 0 ? "hot" : "", onclick: () => { view.preset = p; view.page = 0; rerender(); } },
        label, h("span", { class: "preset-count" }, fmtNumber(counts.get(p) ?? 0)))));
  };

  const draw = (): void => {
    const analyses = ctx.store.state.ai.analyses;
    const terms = searchTerms(view.q);
    const matching = all.filter((c) => matches(c, analyses, terms));
    drawPresets(matching);
    const list = sortContacts(matching.filter(inPreset), view.sort, view.desc);
    if (!view.selected) walk = [];
    else if (walk.length === 0) walk = list.map((c) => c.id);
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    view.page = Math.min(view.page, pages - 1);
    const rows = list.slice(view.page * PAGE_SIZE, (view.page + 1) * PAGE_SIZE);
    const picked = all.filter((c) => view.picked.has(c.id));
    if (picked.length < view.picked.size) view.picked = new Set(picked.map((c) => c.id));

    const active = (Object.keys(filterNames) as FilterKey[]).filter((k) => view[k]);
    replace(chipsHost, active.length === 0 && !view.q && !view.company ? null : [
      view.company ? h("span", { class: "chip" }, `الشركة: ${view.company.name}`,
        h("button", { type: "button", class: "chip-x", "aria-label": "شيل فلتر الشركة", onclick: () => { view.company = null; view.page = 0; rerender(); } }, icon("close"))) : null,
      view.q ? h("span", { class: "chip" }, `بحث: ${view.q}`) : null,
      ...active.map((k) => {
        const [label, names] = filterNames[k];
        return h("span", { class: "chip" }, `${label}: ${names?.[view[k]] ?? view[k]}`,
          h("button", { type: "button", class: "chip-x", "aria-label": `شيل فلتر ${label}`, onclick: () => { view[k] = ""; view.page = 0; rerender(); } }, icon("close")));
      }),
      h("button", { type: "button", class: "link", onclick: () => { for (const k of active) view[k] = ""; view.q = ""; view.company = null; view.page = 0; rerender(); } }, "امسح الفلاتر"),
    ]);

    const shown = new Set(list);
    const target = picked.length > 0 ? sortContacts(picked, view.sort, view.desc) : list;
    replace(bulkHost, bulkBar(target, list.length, picked.filter((c) => !shown.has(c)).length));
    count.textContent = `${fmtNumber(list.length)} شخص`;

    if (list.length === 0) {
      replace(host, h("div", { class: "card empty" }, h("h2", {}, "ما في حدا بهالفلاتر"), h("p", { class: "muted" }, "جرّب تمسح البحث أو بعض الفلاتر.")));
      return;
    }

    const pageIds = rows.map((c) => c.id);
    const allPicked = pageIds.every((id) => view.picked.has(id));
    const pickAll = h("input", { type: "checkbox", checked: allPicked, "aria-label": "اختار كل الصفحة" });
    pickAll.indeterminate = !allPicked && pageIds.some((id) => view.picked.has(id));
    pickAll.addEventListener("change", () => {
      for (const id of pageIds) {
        if (pickAll.checked) view.picked.add(id);
        else view.picked.delete(id);
      }
      draw();
    });

    const th = (label: string, key: SortKey | null, cls = ""): HTMLElement => {
      if (!key) return h("th", { class: cls }, label);
      const on = view.sort === key;
      return h("th", { class: cls, "aria-sort": on ? (view.desc ? "descending" : "ascending") : "none" },
        h("button", { type: "button", class: on ? "sort on" : "sort", onclick: () => { setSort(key); rerender(); } }, label, h("span", { class: "sort-mark", "aria-hidden": "true" }, on ? (view.desc ? "▼" : "▲") : "")));
    };

    const pager = pages > 1 ? h("nav", { class: "pager", "aria-label": "الصفحات" },
      h("button", { type: "button", class: "secondary small", disabled: view.page === 0, onclick: () => { view.page -= 1; draw(); host.scrollIntoView({ block: "start" }); } }, "السابق"),
      h("span", {}, `صفحة ${view.page + 1} من ${pages}`),
      h("button", { type: "button", class: "secondary small", disabled: view.page >= pages - 1, onclick: () => { view.page += 1; draw(); host.scrollIntoView({ block: "start" }); } }, "التالي"),
    ) : null;

    replace(host,
      h("div", { class: "scroll table-wrap" }, h("table", { class: "grid people" },
        h("thead", {}, h("tr", {},
          h("th", { class: "pick" }, pickAll),
          th("الشخص", "fullName"), th("الشركة", "companyClean", "col-company"), th("الأولوية", "score"),
          th("التواصل", null), th("آخر تواصل", "daysSinceContact"), th("المتابعة", null),
        )),
        h("tbody", {}, rows.map((c) => {
          const pick = h("input", { type: "checkbox", checked: view.picked.has(c.id), "aria-label": `اختار ${c.fullName}` });
          pick.addEventListener("change", () => {
            if (pick.checked) view.picked.add(c.id);
            else view.picked.delete(c.id);
            draw();
          });
          const role = c.positionPrimary || c.positionClean;
          const tr = h("tr", { class: c.id === view.selected ? "selected" : "", "data-id": c.id, tabindex: 0, "aria-label": c.fullName },
            h("td", { class: "pick", onclick: (e: Event) => e.stopPropagation() }, pick),
            h("td", { class: "who" }, h("span", { class: "person" }, avatar(ctx, c),
              h("span", { class: "person-text" },
                h("span", { class: "name" }, c.fullName, c.ai ? h("span", { class: "ai-dot", title: "في رسائل AI" }, " ✦") : null, awaitingMe(c) ? h("span", { class: "dot-hot", title: "بستنى ردك" }) : null),
                role ? h("span", { class: "sub", dir: "auto" }, role) : null,
                c.tracking.tags.length > 0 ? h("span", { class: "chips" }, c.tracking.tags.map((t) => h("span", { class: "chip small" }, t))) : null,
              ))),
            h("td", { class: "col-company", dir: "auto" }, c.companyClean || "—", c.companies.length > 1 ? h("span", { class: "muted small", title: c.companies.slice(1).join("، ") }, ` +${c.companies.length - 1}`) : null),
            h("td", { "data-label": "الأولوية" }, h("span", { class: "prio" }, badge(c.bucket, `bucket-${c.bucket}`), h("span", { class: "muted small" }, c.score))),
            h("td", { "data-label": "التواصل" }, badge(MODE_AR[c.mode] ?? c.mode, `mode-${c.mode}`)),
            h("td", { "data-label": "آخر تواصل", class: "nowrap" }, ago(c.daysSinceContact)),
            h("td", { "data-label": "المتابعة" }, statusBadge(c.tracking.status)),
          );
          const open = (): void => {
            view.selected = c.id;
            view.tab = "overview";
            rerender();
          };
          tr.addEventListener("click", open);
          tr.addEventListener("keydown", (e) => {
            if (e.target === tr && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              open();
            }
          });
          return tr;
        })),
      )),
      pager,
    );
  };

  const bulkBar = (target: Contact[], total: number, hidden: number): Array<HTMLElement | null> => {
    const picked = view.picked.size;
    const source = select(MESSAGE_SOURCES, view.source, (v) => (view.source = v as MessageSource), { "aria-label": "نوع الرسالة" });
    const queue = (): void => {
      const { profile, ai } = ctx.store.state;
      const ready = target.filter(canMessage).slice(0, MAX_BATCH);
      if (ready.length === 0) return ctx.toast("ما في حدا عنده رابط بروفايل بهالنتيجة", "error");
      queueMessages(ctx, ready.map((c) => ({ contact: c, text: messageFor(c, view.source, profile, ai.templates) })), target.length - ready.length);
    };
    const tagInput = h("input", { type: "text", list: "known-tags", placeholder: "وسم", "aria-label": "وسم", class: "short", value: view.bulkTag });
    tagInput.addEventListener("input", () => (view.bulkTag = tagInput.value));
    const tag = async (): Promise<void> => {
      const values = splitTags(tagInput.value);
      if (values.length === 0 || target.length === 0) return;
      if (!(await confirmDialog({ title: `نضيف الوسم لـ ${fmtNumber(target.length)} شخص؟`, message: `الوسم: ${values.join("، ")}`, confirm: "أضف الوسم" }))) return;
      ctx.store.update((s) => {
        for (const c of target) {
          const next = { ...newTracking(), ...s.tracking[c.id] };
          next.tags = normalizeTags([...next.tags, ...values]);
          s.tracking[c.id] = next;
        }
        view.bulkTag = "";
      });
      ctx.toast(`انضاف الوسم لـ ${fmtNumber(target.length)} شخص`);
    };
    return [
      h("span", { class: "bulk-count" },
        picked > 0 ? h("strong", {}, `${fmtNumber(picked)} مختارين${hidden > 0 ? ` (${fmtNumber(hidden)} مش ظاهرين هون)` : ""}`) : h("strong", {}, `${fmtNumber(total)} شخص`),
        picked > 0 ? h("button", { type: "button", class: "link", onclick: () => { view.picked.clear(); draw(); } }, "إلغاء الاختيار") : h("span", { class: "muted small" }, "اختار ناس من الجدول أو اشتغل على كل النتيجة"),
      ),
      h("span", { class: "bulk-actions" },
        h("span", { class: "row tight" }, source, h("button", { type: "button", class: "small", onclick: queue, disabled: target.length === 0 }, icon("send"), `جهّز رسالة${target.length > MAX_BATCH ? ` (أول ${MAX_BATCH})` : ""}`)),
        h("span", { class: "row tight" }, tagInput, h("button", { type: "button", class: "secondary small", onclick: tag, disabled: target.length === 0 }, "أضف وسم")),
        exportLinks(ctx, "contacts", CONTACT_EXPORT_COLUMNS, () => target),
      ),
    ];
  };

  const search = h("input", { type: "search", placeholder: "ابحث بالاسم أو الشركة أو المنصب أو الوسم", value: view.q, "aria-label": "بحث" });
  search.addEventListener("input", () => {
    view.q = search.value.trim();
    view.page = 0;
    draw();
  });
  const filter = (key: FilterKey, label: string, options: string[], names?: Record<string, string>): HTMLElement =>
    select([["", label], ...options.map((o): [string, string] => [o, names?.[o] ?? o])], view[key], (v) => {
      view[key] = v;
      view.page = 0;
      rerender();
    }, { "aria-label": filterNames[key][0], class: view[key] ? "on" : "" });

  const extraActive = Boolean(view.fn || view.industry || view.tag || view.stage || view.mode);
  draw();
  const selected = view.selected ? all.find((c) => c.id === view.selected) : undefined;
  if (!selected) view.drawerKey = "";
  return h("div", { class: "view" },
    presetsHost,
    h("div", { class: "filters card" },
      h("div", { class: "toolbar" },
        h("span", { class: "search-box" }, icon("search"), search),
        filter("bucket", "كل الأولويات", ["A", "B", "C", "D", "X"], { A: "A", B: "B", C: "C", D: "D", X: "X (مستبعد)" }),
        filter("status", "كل حالات المتابعة", [...STATUSES], STATUS_AR),
        h("span", { class: "sort-pick" }, h("span", { class: "muted small" }, "الترتيب"),
          select(SORTS, view.sort, (v) => { setSort(v as SortKey); rerender(); }, { "aria-label": "الترتيب" }),
          h("button", { type: "button", class: "secondary small", "data-key": "sort-dir", "aria-label": view.desc ? "الترتيب تنازلي، اقلبه" : "الترتيب تصاعدي، اقلبه", title: "اقلب الترتيب", onclick: () => { setSort(view.sort); rerender(); } }, view.desc ? "▼" : "▲")),
        h("button", { type: "button", class: extraActive || view.more ? "secondary small on" : "secondary small", "aria-expanded": String(view.more), onclick: () => { view.more = !view.more; rerender(); } }, icon("filter"), "فلاتر أكثر"),
      ),
      view.more ? h("div", { class: "toolbar more" },
        filter("mode", "كل أنواع التواصل", ["cold", "reconnect", "nudge"], MODE_AR),
        filter("fn", "كل التخصصات", FUNCTION_LABELS),
        filter("industry", "كل القطاعات", INDUSTRY_LABELS),
        tags.length > 0 ? filter("tag", "كل الوسوم", tags.map(([t]) => t), Object.fromEntries(tags.map(([t, n]) => [t, `${t} (${n})`]))) : null,
        hasAnalyses ? filter("stage", "كل مراحل المحادثة", STAGES, STAGE_LABEL) : null,
      ) : null,
      chipsHost,
    ),
    bulkHost,
    count,
    host,
    selected ? drawer(ctx, selected, rerender) : null,
    h("datalist", { id: "known-tags" }, tags.map(([t]) => h("option", { value: t }))),
  );
}
