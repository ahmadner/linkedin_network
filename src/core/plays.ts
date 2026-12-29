import { ProfileVoice, sentence, withArticle } from "./messages";
import { isTwoWay, type PlayKind } from "./opportunities";
import { companyIndex } from "./companies";
import type { Contact, Goal, Lang } from "./types";

export interface PlayBrief {
  kind: PlayKind;
  person: Contact;
  target: Contact | null;
  company: string;
}

const JOB_PURPOSE: Record<PlayKind, string> = {
  intro: "The recipient already talks with the user. Ask them for a warm introduction to a named colleague (target) at their company who is close to hiring, and make it easy: offer a two-line blurb they can forward. Do not ask the recipient for a job.",
  direct: "Direct message to a recruiter or hiring manager (the recipient); if they spoke before, build on that instead of a cold opener. Say why their team fits the user's target role, give one concrete proof point, and ask whether they are hiring for it now or soon, or who the right person is.",
  expand: "The user has a single entry point at this company. Ask the recipient who handles hiring for the user's target role at their company, or for a 15-minute chat about how the team works.",
  reconnect: "The user and the recipient talked before but not for months. Pick the old thread up warmly without re-introducing the user from scratch, share one short update, and ask one light question about their work.",
  signal: "The recipient raised a job, CV, interview or referral topic recently. Move it forward with a short, specific next step (send the CV, confirm a time, ask who to contact).",
};

type OtherGoal = Exclude<Goal, "job_search">;
type GoalKind = Extract<PlayKind, "intro" | "direct" | "expand" | "signal">;

const GOAL_AIM: Record<OtherGoal, string> = {
  sales: "find a customer for the user's work",
  partnership: "find out whether the two sides can work together",
  networking: "build a useful professional relationship and swap experience",
};

const GOAL_PURPOSE: Record<PlayKind, string> = {
  intro: "The recipient already talks with the user. Ask them for a warm introduction to a named colleague (target) at their company, and make it easy: offer a two-line blurb they can forward.",
  direct: "Direct message to the recipient; if they spoke before, build on that instead of a cold opener. Give one concrete proof point and ask whether a short chat makes sense, or who the right person is.",
  expand: "The user has a single entry point at this company. Ask the recipient who the right person to talk to is, or for a 15-minute chat about how the team works.",
  reconnect: JOB_PURPOSE.reconnect,
  signal: "The recipient raised a possible opportunity recently. Move it forward with a short, specific next step.",
};

export function playPurpose(kind: PlayKind, goal: Goal): string {
  if (goal === "job_search" || kind === "reconnect") return JOB_PURPOSE[kind];
  return `${GOAL_PURPOSE[kind]} The user's aim is to ${GOAL_AIM[goal]}. The user is not looking for a job, so do not mention jobs, hiring or a CV.`;
}

export function roleAt(c: Contact, company: string): string {
  const elsewhere = company !== "" && c.companyKey !== "" && companyIndex([...c.companyAliases, company]).keyOf(company) !== c.companyKey;
  return elsewhere ? "" : c.positionPrimary || c.positionClean;
}

const GOAL_REASON: Record<OtherGoal, Record<Lang, string>> = {
  sales: { ar: "عندي شغل ممكن يفيد فريقكم", en: "I work on something that could help your team" },
  partnership: { ar: "حابب أشوف إذا في مجال نتعاون", en: "I would like to see whether there is room to work together" },
  networking: { ar: "حابب نتعرّف ونتبادل الخبرات", en: "I would like to get to know each other and swap experience" },
};

export class PlayWriter extends ProfileVoice {
  build(brief: PlayBrief): { ar: string; en: string } {
    return { ar: this.render(brief, "ar"), en: this.render(brief, "en") };
  }

  private proof(lang: Lang): string[] {
    const h = this.highlight(lang);
    const skills = this.skills(lang);
    const line = lang === "ar"
      ? `أنا ${this.myRole(lang)}${this.yearsPhrase(lang)}${skills ? `، وبشتغل بـ ${skills}` : ""}.`
      : `I am ${this.roleWithArticle()}${this.yearsPhrase(lang)}${skills ? `, working with ${skills}` : ""}.`;
    return h ? [line, sentence(h, lang)] : [line];
  }

  private close(lang: Lang, withCv: boolean): string[] {
    const cv = withCv ? this.cvLine(lang) : "";
    return [...(cv ? ["", cv] : []), "", lang === "ar" ? "شكرًا كثير،" : "Thanks a lot,", this.signature(lang)];
  }

  private renderForGoal(kind: GoalKind, b: PlayBrief, goal: OtherGoal, lang: Lang): string {
    const ar = lang === "ar";
    const g = this.greeting(b.person.greetingName, lang);
    const at = this.atCompany(b.company, lang);
    const reason = GOAL_REASON[goal][lang];
    const spoke = isTwoWay(b.person);
    const theirs = this.theirRolePhrase(roleAt(b.person, b.company), b.company, lang);
    const opener = ar
      ? spoke ? "بتمنى تكون بخير." : `شفت ${theirs}، وحبيت أتواصل معك.`
      : spoke ? "Hope you are doing well." : `I came across ${theirs} and wanted to reach out.`;
    const targetRole = b.target ? roleAt(b.target, b.company) : "";
    const target = `${b.target?.fullName ?? ""}${targetRole ? ` (${targetRole})` : ""}`;

    switch (kind) {
      case "intro":
        return this.finish(ar
          ? [g, "", opener, "", `شفت إن ${target} معكم بالشركة، و${reason}.`,
            "بتعرفه؟ إذا مرتاح، بتقدر تعرّفني عليه برسالة قصيرة؟ هاي نبذة جاهزة بتقدر تبعتها كما هي:", "",
            ...this.proof(lang).map((l) => `> ${l}`), "",
            "وإذا ما بتعرفه منيح أو مش مناسب، ولا يهمك أبدًا.", ...this.close(lang, false)]
          : [g, "", opener, "", `I noticed ${target} is on your team, and ${reason}.`,
            "Do you know them? If you are comfortable, could you introduce me with a short note? Here is a blurb you can forward as is:", "",
            ...this.proof(lang).map((l) => `> ${l}`), "",
            "If you do not know them well or it is not a good fit, no worries at all.", ...this.close(lang, false)]);
      case "direct":
        return this.finish([g, "", opener, "", ...this.proof(lang), "",
          ar ? `${reason}. بناسبك نحكي 15 دقيقة، أو بتدلني على الشخص الأنسب أحكي معه؟`
            : `${reason}. Would a 15-minute chat work for you, or could you point me to the right person?`,
          ...this.close(lang, false)]);
      case "expand":
        return this.finish([g, "", opener, "",
          ar ? `${reason}. بتعرف مين الشخص الأنسب أحكي معه${at}؟ أو إذا عندك 15 دقيقة، بحب أسمع منك كيف الشغل عندكم.`
            : `${reason}. Do you know who the right person to talk to${at} is? Or if you have 15 minutes, I would love to hear how things work there.`,
          "", ...this.proof(lang), ...this.close(lang, false)]);
      case "signal":
        return this.finish([g, "", ar ? "شكرًا على رسالتك." : "Thanks for your message.", "",
          ar ? "مهتم بالموضوع. شو الخطوة الجاية من طرفي؟ بناسبني أي وقت بتقترحه لمكالمة قصيرة."
            : "I am interested. What is the next step on my side? Any time you suggest for a short call works for me.",
          ...this.close(lang, false)]);
    }
  }

  private render(b: PlayBrief, lang: Lang): string {
    const goal = this.profile.targeting.goal;
    if (goal !== "job_search" && b.kind !== "reconnect") return this.renderForGoal(b.kind, b, goal, lang);
    const ar = lang === "ar";
    const g = this.greeting(b.person.greetingName, lang);
    const role = this.wantedRole();
    const at = this.atCompany(b.company, lang);
    const target = b.target;
    const spoke = isTwoWay(b.person);
    const theirRole = roleAt(b.person, b.company);
    const targetRole = target ? roleAt(target, b.company) : "";
    const targetName = target ? target.fullName : "";

    switch (b.kind) {
      case "intro":
        return this.finish(ar
          ? [g, "", "بتمنى تكون بخير.", "",
            `بدور على ${role ? `دور ${role}` : "فرصة"}${at}، وشفت إن ${targetName}${targetRole ? ` (${targetRole})` : ""} معكم بالشركة.`,
            "بتعرفه؟ إذا مرتاح، بتقدر تعرّفني عليه برسالة قصيرة؟ هاي نبذة جاهزة بتقدر تبعتها كما هي:", "",
            ...this.proof(lang).map((l) => `> ${l}`), "",
            "وإذا ما بتعرفه منيح أو مش مناسب، ولا يهمك أبدًا.",
            ...this.close(lang, true)]
          : [g, "", "Hope you are doing well.", "",
            `I am looking at ${role ? `${role} ` : ""}roles${at}, and I noticed ${targetName}${targetRole ? ` (${targetRole})` : ""} is on your team.`,
            "Do you know them? If you are comfortable, could you introduce me with a short note? Here is a blurb you can forward as is:", "",
            ...this.proof(lang).map((l) => `> ${l}`), "",
            "If you do not know them well or it is not a good fit, no worries at all.",
            ...this.close(lang, true)]);
      case "direct":
        return this.finish(ar
          ? [g, "", spoke ? "بتمنى تكون بخير، وشكرًا على حكينا السابق." : `شفت ${this.theirRolePhrase(theirRole, b.company, lang)}، وحبيت أتواصل معك مباشرة.`, "",
            ...this.proof(lang), "",
            `بدور على ${role ? `دور ${role}` : "فرصة مناسبة"}، وبتساءل إذا فريقكم بيوظّف هلأ أو قريبًا بهالمجال، أو مين الشخص الأنسب أحكي معه.`,
            ...this.close(lang, true)]
          : [g, "", spoke ? "Hope you are doing well, and thanks again for our last chat." : `I came across ${this.theirRolePhrase(theirRole, b.company, lang)} and wanted to reach out directly.`, "",
            ...this.proof(lang), "",
            `I am looking for ${role ? withArticle(role) : "a suitable"} role and wanted to ask whether your team is hiring for it now or soon, or who the best person to talk to would be.`,
            ...this.close(lang, true)]);
      case "expand":
        return this.finish(ar
          ? [g, "", spoke ? "بتمنى تكون بخير." : `شفت ${this.theirRolePhrase(theirRole, b.company, lang)}، وحبيت أسألك سؤال سريع.`, "",
            `مهتم بفرص ${role || "شغل"}${at}. بتعرف مين المسؤول عن التوظيف بالفريق التقني عندكم؟ أو إذا عندك 15 دقيقة، بحب أسمع منك كيف الشغل عندكم من جوا.`, "",
            ...this.proof(lang),
            ...this.close(lang, false)]
          : [g, "", spoke ? "Hope you are doing well." : `I came across ${this.theirRolePhrase(theirRole, b.company, lang)} and wanted to ask a quick question.`, "",
            `I am interested in ${role || "job"} opportunities${at}. Do you know who handles hiring for the tech team? Or if you have 15 minutes, I would love to hear how things work there from the inside.`, "",
            ...this.proof(lang),
            ...this.close(lang, false)]);
      case "reconnect":
        return this.finish(ar
          ? [g, "", "زمان ما حكينا! بتمنى تكون بخير وأمورك تمام.", "",
            `حبيت أطمّن عليك وأحكيلك آخر أخباري: ${this.proof(lang).join(" ")}`, "",
            `كيف الشغل معك${at} هالفترة؟`,
            ...this.close(lang, false)]
          : [g, "", "It has been a while! I hope you are doing well.", "",
            `Wanted to check in and share a quick update: ${this.proof(lang).join(" ")}`, "",
            `How are things going${at} these days?`,
            ...this.close(lang, false)]);
      case "signal":
        return this.finish(ar
          ? [g, "", "شكرًا على رسالتك.", "",
            `مهتم جدًا بالموضوع. شو الخطوة الجاية من طرفي؟ ببعتلك السيرة الذاتية أو أي معلومة بتحتاجها، وبناسبني أي وقت بتقترحه لمكالمة قصيرة.`,
            ...this.close(lang, true)]
          : [g, "", "Thanks for your message.", "",
            "I am very interested. What is the next step on my side? I can send my CV or anything else you need, and any time you suggest for a short call works for me.",
            ...this.close(lang, true)]);
    }
  }
}
