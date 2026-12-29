import { textDir } from "../../core/conversation";
import { conversationIndex } from "../../core/conversations";
import { localDay, localStamp, localTime, todayIso } from "../../core/dates";
import { activeOverride, conversations, CONVERSATION_STATUS_LABEL, CONVERSATION_STATUSES, MESSAGE_STATUS_LABEL, statusOf, type Conversation, type ConversationStatus, type InboxItem, type MessageStatus } from "../../core/inbox";
import { searchKey } from "../../core/search";
import { greetingName, personKey } from "../../core/text";
import type { Contact, Dataset, Party } from "../../core/types";
import { INBOX_COLUMNS } from "../../io/excel";
import { analysisResult, runAnalysis, type AnalysisTarget } from "../analysis";
import { avatar, emptyState, exportLinks, type Ctx } from "../context";
import { fmtNumber, h, replace } from "../dom";
import { icon } from "../icons";
import { autoSyncStatus } from "../autoSync";
import { detectSync, linkedinSync, redetectSync, runSync, stopSync, syncJobLine, syncRunning } from "../linkedinSync";
import { openContact } from "./contacts";

const LIST_STEP = 40;
const THREAD_STEP = 60;
const BOTTOM_GAP = 40;
const NO_TEXT = "رسالة بدون نص (مرفق أو صورة)";
const NARROW = "(max-width: 900px)";

type Filter = "" | ConversationStatus;

const FILTERS: Array<[Filter, string]> = [["", "الكل"], ...CONVERSATION_STATUSES.map((s): [Filter, string] => [s, CONVERSATION_STATUS_LABEL[s]])];

const view = { q: "", filter: "" as Filter, selected: "", shown: LIST_STEP, older: 0, keepBottom: false, reveal: false, analysisOpen: true, listTop: 0 };

type Finder = (conv: Conversation) => Contact | null;

function shortDate(iso: string): string {
  const day = localDay(iso);
  return (day === todayIso() && localTime(iso)) || day;
}

function syncCard(ctx: Ctx, rerender: () => void): HTMLElement {
  const { sync } = ctx.store.state.dataset;
  const state = linkedinSync.state;
  const running = syncRunning();
  const start = (): Promise<void> => runSync(ctx, rerender, { messages: true, photos: false, maxConversations: 3000 });
  const last = sync.lastSyncAt ? `آخر مزامنة: ${localStamp(sync.lastSyncAt)}` : "ما في مزامنة لسا. أول مزامنة بتسحب كل الرسائل، فالأفضل ترفع الـ Export أول.";
  return h("section", { class: "card inbox-sync" },
    h("div", { class: "status-ext" },
      h("span", { class: `status-dot ${state}` }),
      h("span", {},
        h("strong", {}, state === "ready" ? "الإضافة شغّالة" : state === "missing" ? "الإضافة مش موصولة" : "بفحص الإضافة…"),
        h("span", { class: "muted small" }, state === "missing" ? "ركّب الإضافة من صفحة البيانات عشان تسحب الرسائل الجديدة." : last),
        state === "ready" ? h("span", { class: linkedinSync.autoPaused ? "error-text small" : "muted small" }, autoSyncStatus(ctx)) : null),
    ),
    h("div", { class: "row tight wrap" },
      state === "missing"
        ? [
          h("button", { type: "button", class: "secondary small", onclick: () => redetectSync(ctx, rerender) }, "جرّب مرة ثانية"),
          h("button", { type: "button", class: "secondary small", onclick: () => ctx.go("data") }, "روح لصفحة البيانات"),
        ]
        : [
          h("button", { type: "button", disabled: state !== "ready" || running, onclick: () => void start() }, icon("refresh"), running ? "عم بزامن…" : "مزامنة الرسائل الجديدة"),
          running ? h("button", { type: "button", class: "secondary", onclick: () => void stopSync(ctx, rerender) }, "إيقاف") : null,
        ],
    ),
    running || linkedinSync.job?.state === "error" ? syncJobLine(linkedinSync.job) : null,
  );
}

export function contactFinder(contacts: Contact[], dataset: Dataset): Finder {
  const bySlug = new Map<string, Contact>();
  const byName = new Map<string, Contact | null>();
  for (const c of contacts) {
    if (c.slug) bySlug.set(c.slug, c);
    const key = personKey(c.fullName);
    if (key) byName.set(key, byName.has(key) ? null : c);
  }
  const index = conversationIndex(dataset);
  return (conv) => {
    const [person, ...others] = conv.people;
    if (!person || others.length > 0) return null;
    const linked = person.slug ? bySlug.get(person.slug) : undefined;
    if (linked) return linked;
    const named = byName.get(personKey(person.name));
    return named && index.of(named).includes(conv.last) ? named : null;
  };
}

const searchKeys = new WeakMap<Conversation, string>();

export function conversationMatches(conv: Conversation, query: string): boolean {
  const raw = query.trim().toLowerCase();
  if (!raw || conv.search.includes(raw)) return true;
  const needle = searchKey(query);
  if (!needle) return false;
  let key = searchKeys.get(conv);
  if (key === undefined) searchKeys.set(conv, key = searchKey(conv.search));
  return key.includes(needle);
}

function openConv(key: string): void {
  Object.assign(view, { selected: key, older: 0, reveal: true, analysisOpen: true });
}

function nameOf(p: Party): string {
  return p.name || p.slug || "—";
}

function title(conv: Conversation): string {
  return conv.people.length > 0 ? conv.people.map(nameOf).join("، ") : "—";
}

function face(ctx: Ctx, conv: Conversation, size: "small" | "large" = "small"): HTMLElement {
  const p = conv.people[0] ?? { name: "", slug: "" };
  return avatar(ctx, { slug: p.slug, fullName: nameOf(p) }, size);
}

function setStatus(ctx: Ctx, all: Conversation[], conv: Conversation, status: ConversationStatus | null): void {
  ctx.store.update((s) => {
    const live = new Set(all.filter((c) => activeOverride(c, s.inbox)).map((c) => c.key));
    for (const key of Object.keys(s.inbox)) if (!live.has(key)) delete s.inbox[key];
    if (status && status !== conv.status) s.inbox[conv.key] = { status, at: conv.last.at };
    else delete s.inbox[conv.key];
  });
}

function statusPicker(ctx: Ctx, all: Conversation[], conv: Conversation): HTMLElement {
  const manual = activeOverride(conv, ctx.store.state.inbox);
  const current = manual?.status ?? conv.status;
  return h("div", { class: "chat-status" },
    h("span", { class: "muted small" }, "حالة المحادثة:"),
    h("div", { class: "segmented", role: "group", "aria-label": "حالة المحادثة" }, CONVERSATION_STATUSES.map((s) =>
      h("button", { type: "button", class: `small status-${s}`, "aria-pressed": String(current === s), onclick: () => setStatus(ctx, all, conv, s) }, CONVERSATION_STATUS_LABEL[s]))),
    manual
      ? h("span", { class: "row tight" }, h("span", { class: "muted small" }, "يدوي، لحد ما توصل رسالة جديدة"), h("button", { type: "button", class: "link small", onclick: () => setStatus(ctx, all, conv, null) }, "رجّعها تلقائي"))
      : h("span", { class: "muted small" }, "تلقائي من آخر رسالة"),
  );
}

function rowState(conv: Conversation, status: ConversationStatus, manual: boolean): HTMLElement {
  if (status === "awaiting_me" && conv.pending > 0 && !manual) return h("span", { class: "nav-count hot", title: "رسائل بانتظار ردّك", "aria-label": `${fmtNumber(conv.pending)} بانتظار ردّك` }, fmtNumber(conv.pending));
  return h("span", { class: `conv-state ${status}` }, manual ? `${CONVERSATION_STATUS_LABEL[status]} ✎` : CONVERSATION_STATUS_LABEL[status]);
}

function conversationRow(ctx: Ctx, conv: Conversation, rerender: () => void): HTMLElement {
  const overrides = ctx.store.state.inbox;
  const status = statusOf(conv, overrides);
  const manual = activeOverride(conv, overrides) !== null;
  const preview = conv.last.content.replace(/\s+/g, " ").trim() || NO_TEXT;
  const active = conv.key === view.selected;
  return h("li", {},
    h("button", {
      type: "button",
      class: `conv ${status}${active ? " active" : ""}`,
      "aria-current": active ? "true" : null,
      onclick: () => {
        if (matchMedia(NARROW).matches) view.listTop = window.scrollY;
        openConv(conv.key);
        rerender();
      },
    },
    face(ctx, conv),
    h("span", { class: "conv-text" },
      h("span", { class: "conv-top" },
        h("strong", { class: "conv-name", dir: "auto" }, title(conv)),
        h("time", { class: "conv-time", datetime: conv.last.at, dir: "ltr" }, shortDate(conv.last.at)),
      ),
      h("span", { class: "conv-bottom" },
        h("span", { class: "conv-preview", dir: "auto" }, conv.last.outgoing ? ["أنا: ", h("bdi", {}, preview)] : preview),
        rowState(conv, status, manual),
      ),
    )),
  );
}

function analysisTarget(ctx: Ctx, conv: Conversation, find: Finder): AnalysisTarget {
  const contact = find(conv);
  const history = conv.items.map((i) => i.message);
  const key = `conversation:${conv.key}`.slice(0, 1500);
  if (contact) {
    const onlyThread = conversationIndex(ctx.store.state.dataset).of(contact).length === history.length;
    return { key: onlyThread ? contact.id : key, partner: contact, contact, history };
  }
  const names = conv.people.map(nameOf);
  return {
    key,
    partner: { greetingName: names.length === 1 ? greetingName("", names[0]!) : names.join("، "), positionPrimary: "", positionClean: "", companyClean: "" },
    contact: null,
    history,
  };
}

function bubbleMeta(item: InboxItem): string {
  const state: Record<MessageStatus, string> = {
    answered: `${MESSAGE_STATUS_LABEL.answered} ✓✓`,
    awaiting_them: `${MESSAGE_STATUS_LABEL.awaiting_them} ✓`,
    awaiting_me: MESSAGE_STATUS_LABEL.awaiting_me,
    replied: "",
  };
  return [localTime(item.message.at), state[item.status]].filter(Boolean).join(" · ");
}

function chatThread(conv: Conversation, rerender: () => void): HTMLElement {
  const group = conv.people.length > 1;
  const shown = Math.min(conv.items.length, THREAD_STEP * (view.older + 1));
  const rows: HTMLElement[] = [];
  let day = "";
  for (const item of conv.items.slice(-shown)) {
    const m = item.message;
    const date = localDay(m.at);
    if (date !== day) {
      day = date;
      rows.push(h("li", { class: "chat-day" }, h("span", { dir: "ltr" }, date)));
    }
    rows.push(h("li", { class: `bubble ${m.outgoing ? "out" : "in"} ${item.status}` },
      group && !m.outgoing ? h("span", { class: "bubble-from", dir: "auto" }, nameOf(m.from)) : null,
      h("span", { class: "bubble-text", dir: textDir(m.content || NO_TEXT) }, m.content || NO_TEXT),
      h("span", { class: "bubble-meta" }, bubbleMeta(item)),
    ));
  }
  return h("div", { class: "chat-body", "data-key": conv.key, tabindex: 0, role: "region", "aria-label": `المحادثة مع ${title(conv)}` },
    shown < conv.items.length ? h("button", { type: "button", class: "secondary small chat-older", onclick: () => { view.older += 1; view.keepBottom = true; rerender(); } }, `اعرض الأقدم (${fmtNumber(conv.items.length - shown)})`) : null,
    h("ol", { class: "chat" }, rows),
  );
}

function analysisBox(result: HTMLElement): HTMLElement {
  const box = h("details", { class: "chat-analysis", open: view.analysisOpen }, h("summary", {}, "تحليل المحادثة بالذكاء الاصطناعي"), result);
  box.addEventListener("toggle", () => {
    if (box.isConnected) view.analysisOpen = box.open;
  });
  return box;
}

function keepScroll(selected: string): void {
  const list = document.querySelector<HTMLElement>(".conv-list");
  const body = document.querySelector<HTMLElement>(".chat-body");
  const listTop = list?.scrollTop ?? 0;
  const same = body !== null && body.dataset.key === selected;
  const top = body?.scrollTop ?? 0;
  const fromBottom = body ? body.scrollHeight - top : 0;
  const atBottom = !same || fromBottom - body.clientHeight < BOTTOM_GAP;
  const { keepBottom, reveal } = view;
  Object.assign(view, { keepBottom: false, reveal: false });
  queueMicrotask(() => {
    const nextList = document.querySelector<HTMLElement>(".conv-list");
    if (nextList) nextList.scrollTop = listTop;
    const next = document.querySelector<HTMLElement>(".chat-body");
    if (!next) return;
    next.scrollTop = same && keepBottom ? next.scrollHeight - fromBottom : atBottom ? next.scrollHeight : top;
    if (reveal && matchMedia(NARROW).matches) document.querySelector(".chat-panel")?.scrollIntoView({ block: "start" });
  });
}

function chatPanel(ctx: Ctx, all: Conversation[], conv: Conversation | undefined, find: Finder, rerender: () => void): HTMLElement {
  if (!conv) return h("section", { class: "card chat-panel chat-empty" }, icon("message"), h("p", { class: "muted" }, "اختار محادثة من القائمة عشان تشوفها هون."));
  const target = analysisTarget(ctx, conv, find);
  const result = analysisResult(ctx, target);
  const contact = target.contact;
  const role = contact ? [contact.positionPrimary || contact.positionClean, contact.companyClean].filter(Boolean).join(" · ") : "";
  return h("section", { class: "card chat-panel" },
    h("header", { class: "chat-head" },
      h("button", { type: "button", class: "secondary small chat-back", onclick: () => { view.selected = ""; rerender(); window.scrollTo({ top: view.listTop }); } }, icon("back"), "كل المحادثات"),
      h("span", { class: "person" }, face(ctx, conv, "large"),
        h("span", { class: "person-text" },
          contact
            ? h("button", { type: "button", class: "link inbox-name", dir: "auto", onclick: () => openContact(ctx, contact.id) }, title(conv))
            : h("strong", { class: "inbox-name", dir: "auto" }, title(conv)),
          h("span", { class: "sub", dir: "auto" }, role || `${fmtNumber(conv.items.length)} رسالة`),
        )),
      h("span", { class: "row tight wrap chat-actions" },
        conv.thread ? h("a", { class: "button secondary small", href: conv.thread, target: "_blank", rel: "noopener noreferrer" }, icon("external"), "افتح على LinkedIn") : null,
        h("button", { type: "button", class: "small", onclick: () => { view.analysisOpen = true; void runAnalysis(ctx, target); } }, icon("spark"), result ? "حلّل من جديد" : "حلّل بالذكاء الاصطناعي"),
      ),
    ),
    statusPicker(ctx, all, conv),
    result ? analysisBox(result) : null,
    chatThread(conv, rerender),
  );
}

export function renderMessages(ctx: Ctx, rerender: () => void): HTMLElement {
  void detectSync(ctx, rerender);
  const sync = syncCard(ctx, rerender);
  if (!ctx.store.hasData && ctx.store.state.dataset.messages.length === 0) return h("div", { class: "view" }, sync, emptyState("ما في بيانات لسا", "ارفع ملف الـ Export من LinkedIn أو اعمل مزامنة من الإضافة، وبعدها بتطلع كل محادثاتك هون.", ["روح لصفحة البيانات", () => ctx.go("data")]));

  const all = conversations(ctx.store.state.dataset.messages);
  const find = contactFinder(ctx.store.analysis.contacts, ctx.store.state.dataset);
  const overrides = ctx.store.state.inbox;
  const statuses = new Map(all.map((c) => [c.key, statusOf(c, overrides)]));
  const counts: Record<Filter, number> = { "": all.length, awaiting_me: 0, awaiting_them: 0, done: 0 };
  for (const status of statuses.values()) counts[status] += 1;
  const selected = all.find((c) => c.key === view.selected);
  if (!selected) view.selected = "";

  const listHost = h("ul", { class: "conv-list" });
  const summary = h("p", { class: "muted small", "aria-live": "polite" });
  let filtered: Conversation[] = [];

  const draw = (): void => {
    filtered = all.filter((c) => (!view.filter || statuses.get(c.key) === view.filter) && conversationMatches(c, view.q));
    summary.textContent = filtered.length === all.length ? `${fmtNumber(all.length)} محادثة` : `${fmtNumber(filtered.length)} من ${fmtNumber(all.length)} محادثة`;
    if (filtered.length === 0) {
      replace(listHost, h("li", { class: "empty-line" }, h("p", {}, all.length === 0 ? "ما في رسائل لسا. اعمل مزامنة أو ارفع ملف الـ Export." : "ما في محادثات بهالبحث أو الحالة.")));
      return;
    }
    replace(listHost,
      filtered.slice(0, view.shown).map((c) => conversationRow(ctx, c, rerender)),
      filtered.length > view.shown ? h("li", {}, h("button", { type: "button", class: "secondary small conv-more", onclick: () => { view.shown += LIST_STEP; draw(); } }, `اعرض أكثر (${fmtNumber(filtered.length - view.shown)})`)) : null,
    );
  };

  const search = h("input", { type: "search", placeholder: "ابحث بالاسم أو نص الرسائل", value: view.q, "aria-label": "بحث بالمحادثات" });
  search.addEventListener("input", () => {
    view.q = search.value;
    view.shown = LIST_STEP;
    draw();
    listHost.scrollTop = 0;
  });

  draw();
  keepScroll(view.selected);

  return h("div", { class: "view" },
    sync,
    h("div", { class: selected ? "inbox-layout open" : "inbox-layout" },
      h("section", { class: "card conv-pane" },
        h("div", { class: "presets", role: "group", "aria-label": "حالة المحادثة" }, FILTERS.map(([id, label]) =>
          h("button", { type: "button", "aria-pressed": String(view.filter === id), class: id === "awaiting_me" && counts[id] > 0 ? "hot" : "", onclick: () => { view.filter = id; view.shown = LIST_STEP; listHost.scrollTop = 0; rerender(); } },
            label, h("span", { class: "preset-count" }, fmtNumber(counts[id]))))),
        h("span", { class: "search-box" }, icon("search"), search),
        h("div", { class: "row tight wrap conv-tools" }, summary, exportLinks(ctx, "messages", INBOX_COLUMNS, () => filtered.flatMap((c) => c.items))),
        listHost,
      ),
      chatPanel(ctx, all, selected, find, rerender),
    ),
  );
}

export function openConversation(ctx: Ctx, key: string): void {
  openConv(key);
  Object.assign(view, { filter: "", q: "", shown: LIST_STEP, listTop: 0 });
  ctx.go("messages");
}
