import { localStamp } from "../../core/dates";
import { card, noData, type Ctx } from "../context";
import { fmtNumber, h } from "../dom";

const FLAGGED_ROWS = 500;

const ISSUE_AR: Record<string, string> = {
  missing_company: "بدون شركة",
  missing_position: "بدون منصب",
  missing_profile_url: "بدون رابط بروفايل",
  duplicate_merged: "مكرر واندمج",
  repaired_shifted_row: "سطر أعمدته كانت مزاحة وتصلّح",
  unparsable_connected_on: "تاريخ الاتصال مش مفهوم",
};

const IDENTITY_AR: Record<string, string> = {
  "not determined": "ما انعرف",
  "LinkedIn sync": "من المزامنة",
  "Profile.csv": "من Profile.csv",
  "most frequent sender in messages.csv": "أكثر مرسل بملف messages.csv",
};

export function renderQuality(ctx: Ctx): HTMLElement {
  if (!ctx.store.hasData) return noData(ctx);
  const { contacts, quality, profileGaps } = ctx.store.analysis;
  const { sync, importMeta } = ctx.store.state.dataset;
  const sources = [importMeta.exportLabel, sync.lastSyncAt ? `مزامنة LinkedIn ${localStamp(sync.lastSyncAt)}` : ""].filter(Boolean);
  const count = (fn: (c: (typeof contacts)[number]) => boolean): string => fmtNumber(contacts.filter(fn).length);
  const rows: Array<[string, string]> = [
    ["المصادر", sources.join(" · ") || "—"],
    ["صاحب الحساب", `${quality.ownerName || "غير معروف"} (${IDENTITY_AR[quality.identityMethod] ?? quality.identityMethod})`],
    ["ملفات السجل الموجودة", quality.historyFound.join(", ") || "لا شي"],
    ["ملفات السجل الناقصة", quality.historyMissing.join(", ") || "لا شي"],
    ["سطور الأشخاص (كل المصادر)", fmtNumber(quality.rowsInFile)],
    ["سطور ما انقرأت", fmtNumber(quality.skippedRows)],
    ["مكرر اندمج", fmtNumber(quality.duplicatesRemoved)],
    ["رسائل", fmtNumber(quality.messagesTotal)],
    ["دعوات", fmtNumber(quality.invitationsTotal)],
    ["سجل يدوي", fmtNumber(quality.logTotal)],
    ["سجل مطابق برابط البروفايل", count((c) => c.historyMatch === "profile URL")],
    ["سجل مطابق بالاسم بس", count((c) => c.historyMatch === "name match")],
    ["بدون شركة", count((c) => !c.companyClean)],
    ["بدون منصب", count((c) => !c.positionClean)],
    ["مستوى غير معروف", count((c) => c.seniority === "Unknown")],
    ["تخصص غير معروف", count((c) => c.function === "Unknown")],
    ["قطاع غير معروف", count((c) => c.industry === "Unknown")],
    ["تصنيفات من AI", count((c) => c.aiClassified)],
  ];
  const flagged = contacts.filter((c) => c.issues.some((i) => i !== "duplicate_merged"));
  return h("div", { class: "view" },
    profileGaps.length > 0 ? card("نواقص بملفك", h("ul", {}, profileGaps.map((g) => h("li", {}, g))), h("button", { type: "button", class: "secondary", onclick: () => ctx.go("profile") }, "كمّل ملفك")) : null,
    card("مصدر البيانات وجودتها", h("div", { class: "scroll", tabindex: 0, role: "region", "aria-label": "مصدر البيانات وجودتها" }, h("table", { class: "grid compact" }, h("tbody", {}, rows.map(([k, v]) => h("tr", {}, h("th", {}, k), h("td", {}, v))))))),
    quality.warnings.length > 0 ? card("ملاحظات", h("ul", {}, quality.warnings.map((w) => h("li", {}, w)))) : null,
    card("حقول LinkedIn ما بيعطيها",
      h("ul", {},
        h("li", {}, "المدينة والدولة (إلا إذا موجودة برابط البروفايل)"),
        h("li", {}, "رقم الهاتف، عدد المتابعين، ملخص البروفايل، المهارات"),
        h("li", {}, "التاريخ الوظيفي ومدة البقاء بالشركة"),
        h("li", {}, "حجم الشركة وموقعها"),
        h("li", {}, "الشركة الحالية بتنقرأ من بروفايل الشخص وقت المزامنة. إذا ما انقرأت، بتنستنتج من الـ Headline إذا مكتوبة بصيغة \"Title at Company\""),
      ),
    ),
    flagged.length > 0 ? card(`سطور فيها ملاحظات (${fmtNumber(flagged.length)})`,
      flagged.length > FLAGGED_ROWS ? h("p", { class: "muted small" }, `هون أول ${fmtNumber(FLAGGED_ROWS)} سطر.`) : null,
      h("div", { class: "scroll short", tabindex: 0, role: "region", "aria-label": "سطور فيها ملاحظات" }, h("table", { class: "grid compact" },
        h("thead", {}, h("tr", {}, h("th", {}, "الاسم"), h("th", {}, "الشركة"), h("th", {}, "الملاحظة"))),
        h("tbody", {}, flagged.slice(0, FLAGGED_ROWS).map((c) => h("tr", {}, h("td", {}, c.fullName), h("td", {}, c.companyClean), h("td", {}, c.issues.map((i) => ISSUE_AR[i] ?? i).join("، "))))),
      ))) : null,
  );
}
