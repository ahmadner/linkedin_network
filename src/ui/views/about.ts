import { card } from "../context";
import { h } from "../dom";

const DEVELOPER = "Ahmad Nueirat";
const WEBSITE = "https://ahmadner.github.io/";
const SOURCE = "https://github.com/ahmadner/linkedin_network";

function link(href: string): HTMLElement {
  return h("a", { href, target: "_blank", rel: "noopener noreferrer", dir: "ltr" }, href.replace(/^https:\/\//, "").replace(/\/$/, ""));
}

export function renderAbout(): HTMLElement {
  return h("div", { class: "view" },
    card("شو بتعمل الأداة",
      h("p", {}, "أداة مجانية بتحلل شبكتك على LinkedIn: بترتب جهات الاتصال حسب الأهمية، بتلاقي الفرص والفجوات، بتنظم رسائلك، وبتساعدك تكتب رسائل ومنشورات مناسبة لأهدافك."),
      h("p", { class: "muted" }, "كل بياناتك بتضل بمتصفحك، وما في سيرفر بيستقبل ملفاتك. الطلبات الوحيدة اللي بتطلع هي للذكاء الاصطناعي، بمفتاح OpenAI تبعك، وبس لما تطلبها."),
    ),
    card("المطور",
      h("dl", { class: "facts" },
        h("dt", {}, "الاسم"), h("dd", {}, h("bdi", {}, DEVELOPER)),
        h("dt", {}, "الموقع"), h("dd", {}, link(WEBSITE)),
        h("dt", {}, "الكود المصدري"), h("dd", {}, link(SOURCE)),
      ),
    ),
  );
}
