import type { OutboxDraft, OutboxItem, OutboxKind, OutboxResponse } from "../../../extension/src/protocol";
import { conversationIndex } from "../../core/conversations";
import { profileLink, threadUrl } from "../../core/links";
import { INVITE_NOTE_LIMIT, MAX_BATCH, newCandidates, peopleSearchUrl, personalize, sentTracking } from "../../core/outreach";
import { candidateId, canMessage, emptyQueue, invitedKeys, MAX_CANDIDATES, parseQueue, recipientOf, unsentDrafts, type InviteDraft, type MessageDraft, type SendQueue } from "../../core/sendQueue";
import type { Contact, Tracking } from "../../core/types";
import { outboxCancel, outboxStart, outboxStatus, searchCandidates } from "../../linkedin/bridge";
import { ago, avatar, badge, linkedinLinks, type Ctx } from "../context";
import { copyText, fmtNumber, h, whenIdle } from "../dom";
import { arabicError, errorText } from "../errors";

const QUEUE_KEY = "lnt.outreach.queue";

function loadQueue(): SendQueue {
  try {
    return parseQueue(localStorage.getItem(QUEUE_KEY));
  } catch {
    return emptyQueue();
  }
}

const view = {
  ...loadQueue(),
  search: null as string | null,
  confirmMessages: false,
  confirmInvites: false,
  status: null as OutboxResponse | null,
  extension: "unknown" as "unknown" | "ready" | "missing",
  tab: "message" as OutboxKind,
  checkedAt: 0,
  starting: false,
};

const RECHECK_MS = 60_000;
const RECENT_DAYS = 3;

const applied = new Set<string>();
let poller: ReturnType<typeof setInterval> | undefined;
let renderQueued = false;

const ITEM_STATE: Record<OutboxItem["state"], [string, string]> = { pending: ["بالانتظار", ""], sent: ["انبعتت", "good"], failed: ["فشلت", "bad"] };

function setQueue(patch: Partial<SendQueue>): void {
  Object.assign(view, patch);
  const { messages, candidates, note } = view;
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ messages, candidates, note } satisfies SendQueue));
  } catch {
    return;
  }
}

export async function clearQueue(): Promise<void> {
  if (view.status?.job?.state === "running") view.status = await outboxCancel().catch(() => view.status);
  setQueue(emptyQueue());
  view.confirmMessages = false;
  view.confirmInvites = false;
}

export function queueMessages(ctx: Ctx, items: Array<{ contact: Contact; text: string }>, leftOut = 0): void {
  let added = 0;
  for (const { contact, text } of items) {
    if (!canMessage(contact) || !text.trim()) continue;
    const draft = { key: contact.id, ...recipientOf(contact), name: contact.fullName, text: text.trim() };
    const index = view.messages.findIndex((d) => d.key === draft.key);
    if (index >= 0) {
      view.messages[index] = draft;
      added += 1;
    } else if (view.messages.length < MAX_BATCH) {
      view.messages.push(draft);
      added += 1;
    }
  }
  setQueue({ messages: view.messages });
  view.confirmMessages = false;
  view.tab = "message";
  const skipped = items.length - added + leftOut;
  ctx.toast(skipped > 0 ? `انضاف ${fmtNumber(added)} لقائمة الإرسال. ${fmtNumber(skipped)} ما انضافوا (بدون رابط أو رسالة، أو القائمة وصلت ${MAX_BATCH}).` : `انضاف ${fmtNumber(added)} لقائمة الإرسال`);
  ctx.go("outreach");
}

function markSent(ctx: Ctx, status: OutboxResponse): void {
  const job = status.job;
  if (!job || job.kind !== "message") return;
  const fresh = job.items.filter((i) => i.state === "sent" && !applied.has(`${job.id}|${i.key}`));
  if (fresh.length === 0) return;
  for (const i of fresh) applied.add(`${job.id}|${i.key}`);
  const tracking = ctx.store.state.tracking;
  const changes = fresh.map((i) => [i.key, sentTracking(tracking[i.key], i.at)] as const).filter((c): c is readonly [string, Tracking] => c[1] !== null);
  if (changes.length === 0) return;
  ctx.store.update((s) => {
    for (const [key, next] of changes) s.tracking[key] = next;
  }, { emit: false });
}

function settle(status: OutboxResponse): void {
  const job = status.job;
  if (!job || job.state === "running") return;
  const invited = invitedKeys(job);
  const messages = job.kind === "message" ? unsentDrafts(view.messages, job.items) : view.messages;
  const candidates = view.candidates.filter((c) => !invited.has(candidateId(c)));
  if (messages.length !== view.messages.length || candidates.length !== view.candidates.length) setQueue({ messages, candidates });
}

function renderWhenIdle(rerender: () => void): void {
  if (renderQueued) return;
  renderQueued = true;
  whenIdle(() => {
    renderQueued = false;
    rerender();
  });
}

async function refresh(ctx: Ctx, rerender: () => void): Promise<void> {
  view.checkedAt = Date.now();
  try {
    const status = await outboxStatus();
    const changed = status.job?.updatedAt !== view.status?.job?.updatedAt || JSON.stringify(status.usage) !== JSON.stringify(view.status?.usage) || view.extension !== "ready";
    view.status = status;
    view.extension = "ready";
    markSent(ctx, status);
    settle(status);
    if (status.job?.state !== "running") stopPolling();
    else startPolling(ctx, rerender);
    if (changed) renderWhenIdle(rerender);
  } catch {
    stopPolling();
    if (view.extension !== "missing") {
      view.extension = "missing";
      renderWhenIdle(rerender);
    }
  }
}

export function watchOutbox(ctx: Ctx, rerender: () => void): void {
  if (view.checkedAt === 0) void refresh(ctx, rerender);
}

function startPolling(ctx: Ctx, rerender: () => void): void {
  poller ??= setInterval(() => void refresh(ctx, rerender), 3000);
}

function stopPolling(): void {
  clearInterval(poller);
  poller = undefined;
}

async function start(ctx: Ctx, rerender: () => void, kind: OutboxKind, items: OutboxDraft[]): Promise<void> {
  if (view.starting) return;
  view.starting = true;
  try {
    view.status = await outboxStart(kind, items);
    const skipped = items.length - (view.status.job?.items.length ?? 0);
    if (skipped > 0) ctx.toast(`${fmtNumber(skipped)} ما دخلوا بقائمة الإرسال لأن الرابط مش صالح أو النص طويل كثير.`, "error");
    if (kind === "message") view.confirmMessages = false;
    else view.confirmInvites = false;
    startPolling(ctx, rerender);
    rerender();
  } catch (error) {
    ctx.toast(errorText(error), "error");
  } finally {
    view.starting = false;
  }
}

async function stop(ctx: Ctx, rerender: () => void): Promise<void> {
  try {
    view.status = await outboxCancel();
    await refresh(ctx, rerender);
    rerender();
  } catch (error) {
    ctx.toast(errorText(error), "error");
  }
}

function riskNote(): HTMLElement {
  return h("details", { class: "advice warn-note" },
    h("summary", {}, h("strong", {}, "قواعد الأمان: "), "واحد كل 45 لـ 120 ثانية، وبحد أقصى 25 رسالة و20 طلب باليوم."),
    h("p", {}, "الإرسال الآلي ممكن يخالف شروط LinkedIn، والإرسال الكثير أو المتشابه ممكن يوقف حسابك مؤقتًا. عشان هيك الأداة بتبعت واحد كل 45 لـ 120 ثانية، بحد أقصى 25 رسالة و20 طلب تواصل باليوم، وبتوقف لحالها إذا LinkedIn أعطى أي تحذير أو طلب تحقق. راجع كل رسالة قبل ما تبعت، واكتبها شخصية قد ما بتقدر."),
  );
}

function meter(label: string, used: number, limit: number): HTMLElement {
  const fill = h("span", { class: "bar" });
  fill.style.inlineSize = `${Math.min(100, Math.round((used / Math.max(1, limit)) * 100))}%`;
  return h("div", { class: used >= limit ? "meter full" : "meter" },
    h("span", { class: "meter-label" }, label, h("span", { class: "muted" }, `${fmtNumber(used)} / ${fmtNumber(limit)}`)),
    h("span", { class: "bar-track", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": limit, "aria-valuenow": used, "aria-label": label }, fill));
}

function statusBar(rerender: () => void): HTMLElement {
  const usage = view.status?.usage;
  const state = view.extension;
  return h("section", { class: "card status-bar" },
    h("div", { class: "status-ext" },
      h("span", { class: `status-dot ${state}` }),
      h("span", {}, h("strong", {}, state === "ready" ? "الإضافة شغّالة" : state === "missing" ? "الإضافة مش موصولة" : "بفحص الإضافة…"),
        h("span", { class: "muted small" }, state === "missing" ? "بتقدر تستعمل \"انسخ وافتح\" وتبعت بإيدك." : state === "ready" ? "الإرسال بيصير من متصفحك وبحسابك." : "")),
      state === "missing" ? h("button", { type: "button", class: "secondary small", onclick: () => { view.extension = "unknown"; rerender(); } }, "جرّب مرة ثانية") : null,
    ),
    usage ? h("div", { class: "meters" },
      meter("رسائل اليوم", usage.message.day, usage.message.limits.day),
      meter("رسائل الأسبوع", usage.message.week, usage.message.limits.week),
      meter("طلبات اليوم", usage.invite.day, usage.invite.limits.day),
      meter("طلبات الأسبوع", usage.invite.week, usage.invite.limits.week),
    ) : null,
  );
}

function remaining(kind: OutboxKind): number {
  const u = view.status?.usage[kind];
  return u ? Math.max(0, Math.min(u.limits.day - u.day, u.limits.week - u.week)) : 0;
}

function jobCard(ctx: Ctx, rerender: () => void, kind: OutboxKind): HTMLElement | null {
  const job = view.status?.job;
  if (!job || job.kind !== kind) return null;
  const sent = job.items.filter((i) => i.state === "sent").length;
  const running = job.state === "running";
  const next = running && job.nextAt > Date.now() ? ` · الجاي حوالي الساعة ${new Date(job.nextAt).toLocaleTimeString("en-GB")}` : "";
  return h("div", { class: "job" },
    h("div", { class: "row tight wrap" },
      badge(running ? "شغّال" : job.state === "done" ? "خلص" : "وقف", running ? "" : job.state === "done" ? "good" : "warn"),
      h("span", {}, `${fmtNumber(sent)} من ${fmtNumber(job.items.length)} انبعتوا${next}`),
      running ? h("button", { type: "button", class: "secondary", onclick: () => void stop(ctx, rerender) }, "إيقاف") : null,
    ),
    job.error ? h("p", { class: "error-text" }, arabicError(job.error)) : null,
    h("ul", { class: "outbox-items" }, job.items.map((i) => h("li", {},
      badge(ITEM_STATE[i.state][0], ITEM_STATE[i.state][1]), " ", h("span", { dir: "auto" }, i.name || i.slug || i.memberId),
      i.error ? h("small", { class: "muted" }, ` · ${arabicError(i.error)}`) : null,
    ))),
  );
}

function confirmBox(checked: boolean, label: string, onChange: (v: boolean) => void): HTMLElement {
  const input = h("input", { type: "checkbox", checked });
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "check" }, input, ` ${label}`);
}

function beingSent(d: MessageDraft): boolean {
  const job = view.status?.job;
  return job?.state === "running" && job.kind === "message" && job.items.some((i) => i.key === d.key && i.state !== "failed" && i.text === d.text.trim());
}

function recentlySent(contact: Contact | undefined): contact is Contact {
  return contact?.history.lastDirection === "me -> them" && contact.daysSinceContact !== null && contact.daysSinceContact <= RECENT_DAYS;
}

function messageRow(ctx: Ctx, d: MessageDraft, rerender: () => void): HTMLElement {
  const contact = ctx.store.analysis.contacts.find((c) => c.id === d.key);
  const locked = beingSent(d);
  const area = h("textarea", { rows: 5, readonly: locked, dir: /[؀-ۿ]/.test(d.text) ? "rtl" : "ltr", "aria-label": d.name });
  area.value = d.text;
  const count = h("span", { class: "count" }, String(d.text.length));
  area.addEventListener("input", () => {
    d.text = area.value;
    setQueue({});
    count.textContent = String(area.value.length);
  });
  const copyOpen = async (): Promise<void> => {
    if (!(await copyText(d.text))) ctx.toast("ما قدرت أنسخ الرسالة. انسخها بإيدك.", "error");
    const target = (contact && threadUrl(conversationIndex(ctx.store.state.dataset).of(contact))) || profileLink(`https://www.linkedin.com/in/${candidateId(d)}`);
    if (target) window.open(target, "_blank", "noopener,noreferrer");
  };
  const remove = (): void => {
    setQueue({ messages: view.messages.filter((m) => m !== d) });
    rerender();
  };
  return h("li", { class: "draft" },
    h("div", { class: "row tight wrap" },
      h("span", { class: "person" }, contact ? avatar(ctx, contact) : null, h("strong", { dir: "auto" }, d.name)),
      contact ? linkedinLinks(ctx, contact, true) : null,
      count,
      !locked && recentlySent(contact) ? badge(`آخر رسالة منك: ${ago(contact.daysSinceContact)}`, "warn") : null,
      h("button", { type: "button", class: "link", onclick: () => void copyOpen() }, "انسخ وافتح"),
      h("button", { type: "button", class: "link", disabled: locked, onclick: remove }, "شيل"),
    ),
    area,
  );
}

function messagesCard(ctx: Ctx, rerender: () => void): HTMLElement {
  const running = view.status?.job?.state === "running";
  const ready = view.extension === "ready";
  const left = remaining("message");
  const send = (): void => {
    const items = view.messages.filter((d) => d.text.trim()).map((d): OutboxDraft => ({ key: d.key, kind: "message", slug: d.slug, memberId: d.memberId, name: d.name, text: d.text }));
    void start(ctx, rerender, "message", items);
  };
  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, `رسائل جاهزة للإرسال (${fmtNumber(view.messages.length)})`)),
    jobCard(ctx, rerender, "message"),
    view.messages.length === 0
      ? h("div", { class: "empty-line" },
        h("p", {}, "القائمة فاضية. افتح أي شخص واضغط \"جهّز رسالة\"، أو اختار ناس من جهات الاتصال واضغط \"جهّز رسالة\"."),
        h("button", { type: "button", class: "secondary small", onclick: () => ctx.go("contacts") }, "روح لجهات الاتصال"))
      : h("ul", { class: "drafts" }, view.messages.map((d) => messageRow(ctx, d, rerender))),
    view.messages.length > 0 ? h("div", {},
      view.messages.length > left && ready ? h("p", { class: "muted small" }, `باقيلك ${fmtNumber(left)} رسالة ضمن الحد الآمن، فالباقي بضل بالقائمة.`) : null,
      confirmBox(view.confirmMessages, "راجعت كل رسالة وبدي أبعتهم من حسابي", (v) => {
        view.confirmMessages = v;
        rerender();
      }),
      h("div", { class: "row" },
        h("button", { type: "button", disabled: !ready || running || !view.confirmMessages || left === 0, onclick: send }, `ابعت ${fmtNumber(Math.min(view.messages.length, left))} رسالة`),
        h("button", { type: "button", class: "secondary", disabled: view.messages.some(beingSent), onclick: () => { setQueue({ messages: [] }); rerender(); } }, "فضّي القائمة"),
      ),
    ) : null,
  );
}

function invitesCard(ctx: Ctx, rerender: () => void): HTMLElement {
  const running = view.status?.job?.state === "running";
  const ready = view.extension === "ready";
  const left = remaining("invite");
  const chosen = view.candidates.filter((c) => c.selected);
  const role = ctx.store.state.profile.me.target_roles[0] ?? ctx.store.state.profile.me.current_role;
  const location = ctx.store.state.profile.me.location.split(",")[0]?.trim() ?? "";
  const keywords = (): string => view.search ?? [role, location].filter(Boolean).join(" ");

  const known = (): Set<string> => new Set([
    ...ctx.store.analysis.contacts.map((c) => c.slug),
    ...ctx.store.state.dataset.invitations.filter((i) => i.outgoing).map((i) => i.counterpart.slug),
    ...invitedKeys(view.status?.job),
  ].filter(Boolean));
  const pull = async (): Promise<void> => {
    try {
      const result = await searchCandidates();
      const fresh = newCandidates(result.candidates, known());
      const have = new Set(view.candidates.map(candidateId));
      const added = fresh.filter((c) => !have.has(candidateId(c))).slice(0, Math.max(0, MAX_CANDIDATES - have.size)).map((c): InviteDraft => ({ ...c, selected: true }));
      setQueue({ candidates: [...view.candidates, ...added] });
      view.confirmInvites = false;
      ctx.toast(`لقيت ${fmtNumber(result.candidates.length)} شخص بالصفحة، انضاف منهم ${fmtNumber(added.length)} جديد. روح للصفحة الجاية بالبحث واسحب مرة ثانية إذا بدك أكثر.`);
      rerender();
    } catch (error) {
      ctx.toast(errorText(error), "error");
    }
  };
  const send = (): void => {
    const items = chosen.map((c): OutboxDraft => ({ key: candidateId(c), kind: "invite", slug: c.slug, memberId: c.memberId, name: c.name, text: personalize(view.note, c.name) }));
    void start(ctx, rerender, "invite", items);
  };

  const search = h("input", { type: "text", value: keywords(), "aria-label": "كلمات البحث" });
  search.addEventListener("input", () => (view.search = search.value));
  const note = h("textarea", { rows: 3, placeholder: "مرحبًا {name}، شفت شغلك بـ ... وحابب نكون على تواصل." });
  note.value = view.note;
  const noteCount = h("span", { class: view.note.length > INVITE_NOTE_LIMIT ? "count over" : "count" }, `${view.note.length}/${INVITE_NOTE_LIMIT}`);
  note.addEventListener("input", () => {
    setQueue({ note: note.value });
    noteCount.textContent = `${note.value.length}/${INVITE_NOTE_LIMIT}`;
    noteCount.className = note.value.length > INVITE_NOTE_LIMIT ? "count over" : "count";
    showNote();
  });
  const previews = view.candidates.map((c) => [c, h("p", { class: "muted small", dir: "auto" })] as const);
  const longNote = h("p", { class: "error-text" }, `النوت أطول من ${INVITE_NOTE_LIMIT} حرف لبعض الأشخاص. قصّرها.`);
  const sendButton = h("button", { type: "button", onclick: send }, `ابعت ${fmtNumber(Math.min(chosen.length, left))} طلب`);
  const showNote = (): void => {
    for (const [c, el] of previews) {
      el.textContent = view.note.trim() ? personalize(view.note, c.name) : "";
      el.hidden = !el.textContent;
    }
    const tooLong = chosen.some((c) => personalize(view.note, c.name).length > INVITE_NOTE_LIMIT);
    longNote.hidden = !tooLong;
    sendButton.disabled = !ready || running || !view.confirmInvites || chosen.length === 0 || tooLong || left === 0;
  };
  showNote();

  return h("section", { class: "card" },
    h("div", { class: "card-head" }, h("h2", {}, "طلبات تواصل لناس من مجالك")),
    h("ol", { class: "how" },
      h("li", {}, "اكتب شو بدك تدور وافتح البحث على LinkedIn (درجة ثانية بس)."),
      h("li", {}, "ارجع هون واضغط \"اسحب الأشخاص\". اللي بشبكتك أصلًا بيطلعوا لحالهم."),
      h("li", {}, "راجع القائمة، اختار مين، واكتب نوت إذا بدك، وبعدين ابعت."),
    ),
    jobCard(ctx, rerender, "invite"),
    h("div", { class: "row tight wrap" },
      search,
      h("a", { class: "button secondary", href: peopleSearchUrl(keywords()), target: "_blank", rel: "noopener noreferrer", onclick: (e: Event) => ((e.currentTarget as HTMLAnchorElement).href = peopleSearchUrl(keywords())) }, "افتح البحث على LinkedIn"),
      h("button", { type: "button", disabled: !ready, onclick: () => void pull() }, "اسحب الأشخاص من صفحة البحث"),
    ),
    h("label", { class: "field" }, h("span", { class: "field-label" }, "نوت مع الطلب (اختياري). {name} بتصير الاسم الأول"), note, noteCount),
    view.candidates.length === 0 ? h("p", { class: "muted" }, "ما في أشخاص لسا.") : h("ul", { class: "drafts" }, previews.map(([c, preview]) => {
      const box = h("input", { type: "checkbox", checked: c.selected, "aria-label": c.name });
      box.addEventListener("change", () => {
        c.selected = box.checked;
        setQueue({});
        view.confirmInvites = false;
        rerender();
      });
      const url = `https://www.linkedin.com/in/${c.slug || c.memberId}`;
      return h("li", { class: "draft" },
        h("label", { class: "row tight wrap" }, box,
          h("strong", { dir: "auto" }, c.name), c.degree ? badge(c.degree) : null,
          h("span", { class: "muted small", dir: "auto" }, c.headline),
          h("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: "small" }, "البروفايل"),
        ),
        preview,
      );
    })),
    view.candidates.length > 0 ? h("div", {},
      longNote,
      chosen.length > left && ready ? h("p", { class: "muted small" }, `باقيلك ${fmtNumber(left)} طلب ضمن الحد الآمن، فالباقي بضل بالقائمة.`) : null,
      confirmBox(view.confirmInvites, "راجعت القائمة والنوت وبدي أبعت الطلبات من حسابي", (v) => {
        view.confirmInvites = v;
        rerender();
      }),
      h("div", { class: "row" },
        sendButton,
        h("button", { type: "button", class: "secondary", onclick: () => { setQueue({ candidates: [] }); rerender(); } }, "فضّي القائمة"),
      ),
    ) : null,
  );
}

export function renderOutreach(ctx: Ctx, rerender: () => void): HTMLElement {
  if (view.extension === "unknown" || Date.now() - view.checkedAt > RECHECK_MS || (view.status?.job?.state === "running" && !poller)) void refresh(ctx, rerender);
  const tabs: Array<[OutboxKind, string, number]> = [["message", "الرسائل", view.messages.length], ["invite", "طلبات التواصل", view.candidates.length]];
  return h("div", { class: "view" },
    statusBar(rerender),
    riskNote(),
    h("div", { class: "presets", role: "group", "aria-label": "نوع الإرسال" }, tabs.map(([id, label, n]) =>
      h("button", { type: "button", "aria-pressed": String(view.tab === id), onclick: () => { view.tab = id; rerender(); } }, label, h("span", { class: "preset-count" }, fmtNumber(n))))),
    view.tab === "message" ? messagesCard(ctx, rerender) : invitesCard(ctx, rerender),
  );
}
