import "./styles.css";
import { localStamp } from "./core/dates";
import { replyBacklog } from "./core/insights";
import { afterPress } from "./ui/afterPress";
import { startAutoSync } from "./ui/autoSync";
import { createBusy, createToaster, lastDataAt, type Ctx, type ViewId } from "./ui/context";
import { fmtNumber, fromUser, h, isEditing, replace, ViewHost, whenIdle } from "./ui/dom";
import { icon, type IconName } from "./ui/icons";
import { Store } from "./ui/store";
import { applyTheme, themeToggle } from "./ui/theme";
import { renderAbout } from "./ui/views/about";
import { renderAi } from "./ui/views/ai";
import { renderCompanies } from "./ui/views/companies";
import { contentBadge, renderContent } from "./ui/views/content";
import { closeContact, renderContacts } from "./ui/views/contacts";
import { renderDashboard } from "./ui/views/dashboard";
import { renderData } from "./ui/views/data";
import { renderHome } from "./ui/views/home";
import { renderMessages } from "./ui/views/messages";
import { renderOpportunities } from "./ui/views/opportunities";
import { renderOutreach, watchOutbox } from "./ui/views/outreach";
import { renderProfile } from "./ui/views/profile";
import { renderQuality } from "./ui/views/quality";

interface Page {
  id: ViewId;
  label: string;
  icon: IconName;
  intro: string;
}

const GROUPS: Array<[string, Page[]]> = [
  ["", [
    { id: "home", label: "اليوم", icon: "home", intro: "خطوتك الجاية، ومؤشرات بتقلك وين تركز ووين بتوقف." },
  ]],
  ["شبكتي", [
    { id: "contacts", label: "جهات الاتصال", icon: "users", intro: "كل شبكتك مرتبة حسب الأهمية. اضغط على أي شخص لتشوف تفاصيله ورسائله." },
    { id: "companies", label: "الشركات", icon: "building", intro: "الشركات اللي بتعرف فيها ناس، ومين أحسن مدخل لكل وحدة." },
    { id: "opportunities", label: "الفرص والفجوات", icon: "target", intro: "مين تحكي معه، ووين شبكتك ناقصة مقارنة بأهدافك." },
  ]],
  ["التواصل", [
    { id: "messages", label: "الرسائل", icon: "message", intro: "محادثاتك مرتبة، الأحدث أول. افتح أي محادثة لتقرأها وتحللها بالذكاء الاصطناعي." },
    { id: "outreach", label: "الإرسال", icon: "send", intro: "راجع الرسائل وابعتها، أو ابعت طلبات تواصل لناس بمجالك." },
  ]],
  ["المحتوى", [
    { id: "content", label: "إنتاج المحتوى", icon: "pen", intro: "حلّل منشوراتك، خطط، واكتب منشورات وصور أقوى بالذكاء الاصطناعي. النشر دايمًا بإيدك." },
  ]],
  ["التحليل", [
    { id: "dashboard", label: "المؤشرات", icon: "chart", intro: "أرقام شبكتك ونشاط رسائلك." },
    { id: "quality", label: "جودة البيانات", icon: "check", intro: "شو انقرأ من ملفاتك وشو ناقص." },
  ]],
  ["الإعداد", [
    { id: "data", label: "البيانات والمزامنة", icon: "database", intro: "ارفع ملف الـ Export، اعمل مزامنة، أو احفظ واسترجع شغلك." },
    { id: "profile", label: "ملفي وأهدافي", icon: "user", intro: "معلوماتك وأهدافك. منها بتنكتب الرسائل وبتنحسب الأولويات." },
    { id: "ai", label: "الذكاء الاصطناعي", icon: "spark", intro: "مفتاح OpenAI والموديل، وكتابة الرسائل لمجموعة أشخاص مرة وحدة." },
  ]],
  ["", [
    { id: "about", label: "عن الأداة", icon: "info", intro: "شو بتعمل الأداة، ومين طورها." },
  ]],
];

const PAGES = GROUPS.flatMap(([, pages]) => pages);

const LEAVE_EVENTS = new Set(["change", "blur", "focusout"]);

const QUICK: ViewId[] = ["home", "contacts", "outreach", "content"];

function isView(value: string): value is ViewId {
  return PAGES.some((p) => p.id === value);
}

function syncLabel(store: Store): string {
  if (store.loadError) return store.loadError;
  if (store.saveError) return `الحفظ التلقائي فشل. ${store.saveError}`;
  const { sync, importMeta } = store.state.dataset;
  const at = lastDataAt(store.state.dataset);
  if (!at) return "ما في بيانات لسا";
  return `${at === importMeta.exportImportedAt && at !== sync.lastSyncAt ? "آخر Export" : "آخر مزامنة"}: ${localStamp(at)}`;
}

function loadFailed(reason: string, onContinue: () => void): HTMLElement {
  return h("main", { class: "boot-error" }, h("section", { class: "card empty", role: "alert" },
    h("h1", {}, "ما قدرت أفتح بياناتك المحفوظة"),
    h("p", {}, reason),
    h("p", { class: "muted" }, "بياناتك ما انمسحت وما تغيّرت. سكّر الصفحات الثانية من الأداة وجرّب مرة ثانية، وإذا ضلت المشكلة سكّر المتصفح وافتحه من جديد."),
    h("div", { class: "row" },
      h("button", { type: "button", onclick: () => location.reload() }, "جرّب مرة ثانية"),
      h("button", { type: "button", class: "secondary", onclick: onContinue }, "افتح الأداة وارفع ملف حفظ"),
    ),
  ));
}

async function boot(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) return;
  const store = await Store.open();
  if (store.loadError) root.replaceChildren(loadFailed(store.loadError, () => start(root, store)));
  else start(root, store);
}

function start(root: HTMLElement, store: Store): void {
  const overlays = h("div", { class: "overlays" });
  const toasts = h("div", { class: "toasts", "aria-live": "polite" });
  const toast = createToaster(toasts);
  store.onSaveError = (text) => {
    status.textContent = syncLabel(store);
    toast(`الحفظ التلقائي فشل. ${text}`, "error");
  };
  const nav = h("nav", { class: "nav", id: "all-sections", "aria-label": "الأقسام" });
  const quick = h("nav", { class: "bottom-nav", "aria-label": "التنقل السريع" });
  let menuOpen = false;
  const setMenu = (open: boolean): void => {
    const wasInside = nav.contains(document.activeElement);
    menuOpen = open;
    document.body.classList.toggle("menu-open", open);
    renderQuick();
    if (open) requestAnimationFrame(() => nav.querySelector<HTMLElement>(".nav-item")?.focus());
    else if (wasInside) quick.querySelector("button")?.focus();
  };
  const status = h("p", { class: "side-status" });
  const title = h("h1", {});
  const intro = h("p", { class: "muted" });
  const main = h("main", { id: "main", tabindex: -1 });
  const host = new ViewHost(main);
  const hashView = location.hash.slice(1);
  let current: ViewId = isView(hashView) ? hashView : store.hasData ? "home" : "data";
  let shown: ViewId | null = null;
  let rendering = false;
  let renderAgain = false;
  let refreshWaiting = false;
  let renderQueued = false;
  history.replaceState(null, "", `#${current}`);

  function open(view: ViewId): void {
    const changed = view !== current;
    if (changed && current === "contacts") closeContact();
    current = view;
    if (menuOpen) setMenu(false);
    render();
    if (changed) {
      window.scrollTo({ top: 0 });
      main.focus({ preventScroll: true });
    }
  }

  const ctx: Ctx = {
    store,
    toast,
    busy: createBusy(overlays, toast),
    go: (view) => {
      if (view !== current) history.pushState(null, "", `#${view}`);
      open(view);
    },
  };

  function badgeFor(id: ViewId): string {
    if (id === "content") return contentBadge(ctx);
    if (!store.hasData) return "";
    if (id === "home") {
      const n = replyBacklog(store.analysis.contacts).fresh;
      return n > 0 ? fmtNumber(n) : "";
    }
    if (id === "contacts") return fmtNumber(store.analysis.contacts.length);
    return "";
  }

  function renderQuick(): void {
    const inQuick = QUICK.includes(current);
    replace(quick,
      QUICK.map((id) => {
        const p = PAGES.find((page) => page.id === id)!;
        const count = badgeFor(id);
        const active = id === current && !menuOpen;
        return h("a", { href: `#${id}`, class: active ? "quick-item active" : "quick-item", "aria-current": active ? "page" : null, onclick: (e: Event) => { e.preventDefault(); ctx.go(id); } },
          icon(p.icon), h("span", {}, p.label), count && id !== "contacts" ? h("span", { class: id === "home" ? "nav-count hot" : "nav-count" }, count) : null);
      }),
      h("button", { type: "button", class: menuOpen || !inQuick ? "quick-item active" : "quick-item", "aria-expanded": String(menuOpen), "aria-controls": "all-sections", onclick: () => setMenu(!menuOpen) },
        icon(menuOpen ? "close" : "menu"), h("span", {}, menuOpen ? "سكّر" : "المزيد")),
    );
  }

  function render(byUser = fromUser()): void {
    if (rendering) {
      renderAgain = true;
      return;
    }
    rendering = true;
    try {
      const keepTyped = shown === current && !byUser;
      if (!keepTyped) host.commit();
      do {
        renderAgain = false;
        draw(keepTyped);
      } while (renderAgain);
    } finally {
      rendering = false;
    }
  }

  function refreshFrom(...views: ViewId[]): () => void {
    return () => {
      status.textContent = syncLabel(store);
      if (!views.includes(current)) return;
      if (fromUser() || !isEditing()) return render();
      if (refreshWaiting) return;
      refreshWaiting = true;
      whenIdle(() => {
        refreshWaiting = false;
        if (views.includes(current)) render();
      });
    };
  }

  const refreshSync = refreshFrom("data", "messages");
  const refreshContacts = refreshFrom("contacts");
  const refreshOpportunities = refreshFrom("opportunities");
  const refreshOutreach = refreshFrom("outreach");

  function draw(keepTyped: boolean): void {
    renderQuick();
    replace(nav, GROUPS.map(([group, pages]) => h("div", { class: "nav-group" },
      group ? h("span", { class: "nav-title" }, group) : null,
      pages.map((p) => {
        const count = badgeFor(p.id);
        return h("a", { href: `#${p.id}`, class: p.id === current ? "nav-item active" : "nav-item", "aria-current": p.id === current ? "page" : null, onclick: (e: Event) => { e.preventDefault(); ctx.go(p.id); } },
          icon(p.icon), h("span", { class: "nav-label" }, p.label), count ? h("span", { class: p.id === "home" ? "nav-count hot" : "nav-count" }, count) : null);
      }),
    )));
    const page = PAGES.find((p) => p.id === current) ?? PAGES[0]!;
    title.textContent = page.label;
    intro.textContent = page.intro;
    document.title = `${page.label} · شبكة LinkedIn`;
    status.textContent = syncLabel(store);
    const scrollY = window.scrollY;
    const view = (() => {
      switch (current) {
        case "home": return renderHome(ctx);
        case "data": return renderData(ctx, refreshSync);
        case "contacts": return renderContacts(ctx, refreshContacts);
        case "companies": return renderCompanies(ctx);
        case "dashboard": return renderDashboard(ctx);
        case "opportunities": return renderOpportunities(ctx, refreshOpportunities);
        case "messages": return renderMessages(ctx, refreshSync);
        case "outreach": return renderOutreach(ctx, refreshOutreach);
        case "content": return renderContent(ctx);
        case "profile": return renderProfile(ctx);
        case "ai": return renderAi(ctx);
        case "quality": return renderQuality(ctx);
        case "about": return renderAbout();
      }
    })();
    host.show(view, shown === current, keepTyped);
    shown = current;
    window.scrollTo({ top: scrollY });
  }

  store.subscribe(() => {
    if (rendering || !LEAVE_EVENTS.has(window.event?.type ?? "")) return render();
    if (renderQueued) return;
    renderQueued = true;
    afterPress(() => {
      renderQueued = false;
      render(true);
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && menuOpen) setMenu(false);
  });
  document.addEventListener("click", (e) => {
    const target = e.target instanceof Node ? e.target : null;
    if (menuOpen && target?.isConnected && !nav.contains(target) && !quick.contains(target)) setMenu(false);
  });
  window.addEventListener("hashchange", () => {
    const next = location.hash.slice(1);
    if (isView(next) && next !== current) open(next);
  });

  replace(root,
    h("a", { class: "skip", href: "#main", onclick: (e: Event) => { e.preventDefault(); main.focus(); } }, "انتقل للمحتوى"),
    h("div", { class: "app" },
      h("aside", { class: "sidebar" },
        h("div", { class: "brand" }, h("span", { class: "brand-mark" }, icon("users")), h("span", {}, h("strong", {}, "شبكة LinkedIn"), h("small", {}, "كل البيانات بمتصفحك")), themeToggle()),
        nav,
        status,
      ),
      h("div", { class: "content" },
        h("header", { class: "page-head" }, title, intro),
        main,
      ),
    ),
    quick,
    overlays,
    toasts,
  );
  render();
  startAutoSync(ctx, refreshSync);
  watchOutbox(ctx, refreshOutreach);
}

function refuseFrame(): void {
  replace(document.body, h("p", { class: "loading" }, h("a", { href: location.href, target: "_blank", rel: "noopener noreferrer" }, "افتح الأداة بتبويب لحالها")));
}

applyTheme();
if (window.top === window.self) void boot();
else refuseFrame();
