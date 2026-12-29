import type { CompanyRow, Contact } from "../../core/types";
import { rankCompanies, searchTerms } from "../../core/search";
import { COMPANY_COLUMNS } from "../../io/excel";
import { avatar, badge, exportLinks, noData, type Ctx } from "../context";
import { fmtNumber, h, liveCount, replace } from "../dom";
import { icon } from "../icons";
import { openContact, showCompany } from "./contacts";

const PAGE_SIZE = 50;
const view = { q: "", page: 0, recruiters: false };

function bestContacts(contacts: Contact[]): Map<string, Contact> {
  const best = new Map<string, Contact>();
  for (const c of contacts) {
    for (const key of c.companyKeys) {
      const current = best.get(key);
      if (!current || c.score > current.score) best.set(key, c);
    }
  }
  return best;
}

function membersByCompany(contacts: Contact[]): Map<string, Contact[]> {
  const members = new Map<string, Contact[]>();
  for (const c of contacts) {
    for (const key of c.companyKeys) {
      const list = members.get(key);
      if (list) list.push(c);
      else members.set(key, [c]);
    }
  }
  return members;
}

export function renderCompanies(ctx: Ctx): HTMLElement {
  if (!ctx.store.hasData) return noData(ctx);
  const all = ctx.store.analysis.companies;
  const best = bestContacts(ctx.store.analysis.contacts);
  const members = membersByCompany(ctx.store.analysis.contacts);
  const host = h("div", { class: "view" });
  const count = liveCount();
  const draw = (): void => {
    const hits = rankCompanies(all.filter((r) => !view.recruiters || r.hasRecruiter), members, searchTerms(view.q));
    const list = hits.map((hit) => hit.row);
    const people = new Map(hits.map((hit) => [hit.row.key, hit.person]));
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    view.page = Math.min(view.page, pages - 1);
    const entry = (r: CompanyRow): HTMLElement => {
      const c = people.get(r.key) ?? best.get(r.key);
      if (!c) return h("span", { class: "muted" }, r.topContact || "—");
      return h("button", { type: "button", class: "task-main", onclick: () => openContact(ctx, c.id) }, avatar(ctx, c),
        h("span", { class: "task-text" }, h("span", { class: "task-name" }, c.fullName), h("span", { class: "task-sub", dir: "auto" }, c.positionPrimary || c.positionClean)));
    };
    count.textContent = `${fmtNumber(list.length)} شركة`;
    replace(host,
      h("div", { class: "bulk" }, h("strong", {}, `${fmtNumber(list.length)} شركة`), exportLinks(ctx, "companies", COMPANY_COLUMNS, () => list)),
      list.length === 0 ? h("div", { class: "card empty" }, h("h2", {}, "ما في شركات بهالبحث"), h("p", { class: "muted" }, "جرّب كلمة ثانية.")) : h("div", { class: "scroll", tabindex: 0, role: "region", "aria-label": "جدول الشركات" }, h("table", { class: "grid compact-rows people companies" },
        h("thead", {}, h("tr", {}, ["الشركة", "معارف", "أفضل مدخل", "Recruiter", "أصحاب قرار", "أعلى نقاط"].map((t) => h("th", {}, t)))),
        h("tbody", {}, list.slice(view.page * PAGE_SIZE, (view.page + 1) * PAGE_SIZE).map((r) => h("tr", {},
          h("td", { class: "who" }, h("span", { class: "person-text" }, h("span", { class: "name", dir: "auto" }, r.name), h("span", { class: "sub", dir: "auto" }, r.industry))),
          h("td", { "data-label": "معارف" }, h("button", { type: "button", class: "link", title: "شوفهم بجهات الاتصال", onclick: () => showCompany(ctx, r) }, fmtNumber(r.count))),
          h("td", { class: "entry", "data-label": "أفضل مدخل" }, entry(r)),
          h("td", { "data-label": "Recruiter" }, r.hasRecruiter ? badge("في", "good") : badge("ما في")),
          h("td", { "data-label": "أصحاب قرار" }, fmtNumber(r.decisionMakers)),
          h("td", { "data-label": "أعلى نقاط" }, r.bestScore),
        ))),
      )),
      pages > 1 ? h("nav", { class: "pager", "aria-label": "الصفحات" },
        h("button", { type: "button", class: "secondary small", disabled: view.page === 0, onclick: () => { view.page -= 1; draw(); } }, "السابق"),
        h("span", {}, `صفحة ${view.page + 1} من ${pages}`),
        h("button", { type: "button", class: "secondary small", disabled: view.page >= pages - 1, onclick: () => { view.page += 1; draw(); } }, "التالي"),
      ) : null,
    );
  };
  const search = h("input", { type: "search", placeholder: "ابحث بالشركة أو القطاع أو اسم شخص", value: view.q, "aria-label": "بحث" });
  search.addEventListener("input", () => {
    view.q = search.value.trim();
    view.page = 0;
    draw();
  });
  const recruiters = h("input", { type: "checkbox", checked: view.recruiters });
  recruiters.addEventListener("change", () => {
    view.recruiters = recruiters.checked;
    view.page = 0;
    draw();
  });
  draw();
  return h("div", { class: "view" },
    h("div", { class: "filters card" }, h("div", { class: "toolbar" }, h("span", { class: "search-box" }, icon("search"), search), h("label", { class: "check" }, recruiters, "فيها Recruiter بس"))),
    count,
    host,
  );
}
