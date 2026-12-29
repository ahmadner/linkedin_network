import { ProfileVoice, sentence, withArticle } from "./messages";
import { isTwoWay, type PlayKind } from "./opportunities";
import type { Contact, Lang } from "./types";

export interface PlayBrief {
  kind: PlayKind;
  person: Contact;
  target: Contact | null;
  company: string;
}

export const PLAY_PURPOSE: Record<PlayKind, string> = {
  intro: "The recipient already talks with the user. Ask them for a warm introduction to a named colleague (target) at their company who is close to hiring, and make it easy: offer a two-line blurb they can forward. Do not ask the recipient for a job.",
  direct: "Direct message to a recruiter or hiring manager (the recipient); if they spoke before, build on that instead of a cold opener. Say why their team fits the user's target role, give one concrete proof point, and ask whether they are hiring for it now or soon, or who the right person is.",
  expand: "The user has a single entry point at this company. Ask the recipient who handles hiring for the user's target role at their company, or for a 15-minute chat about how the team works.",
  reconnect: "The user and the recipient talked before but not for months. Pick the old thread up warmly without re-introducing the user from scratch, share one short update, and ask one light question about their work.",
  signal: "The recipient raised a job, CV, interview or referral topic recently. Move it forward with a short, specific next step (send the CV, confirm a time, ask who to contact).",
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

  private render(b: PlayBrief, lang: Lang): string {
    const ar = lang === "ar";
    const g = this.greeting(b.person.greetingName, lang);
    const role = this.wantedRole();
    const at = this.atCompany(b.company, lang);
    const target = b.target;
    const spoke = isTwoWay(b.person);
    const targetRole = target ? target.positionPrimary || target.positionClean : "";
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
          ? [g, "", spoke ? "بتمنى تكون بخير، وشكرًا على حكينا السابق." : `شفت ${this.theirRolePhrase(b.person.positionPrimary || b.person.positionClean, b.company, lang)}، وحبيت أتواصل معك مباشرة.`, "",
            ...this.proof(lang), "",
            `بدور على ${role ? `دور ${role}` : "فرصة مناسبة"}، وبتساءل إذا فريقكم بيوظّف هلأ أو قريبًا بهالمجال، أو مين الشخص الأنسب أحكي معه.`,
            ...this.close(lang, true)]
          : [g, "", spoke ? "Hope you are doing well, and thanks again for our last chat." : `I came across ${this.theirRolePhrase(b.person.positionPrimary || b.person.positionClean, b.company, lang)} and wanted to reach out directly.`, "",
            ...this.proof(lang), "",
            `I am looking for ${role ? withArticle(role) : "a suitable"} role and wanted to ask whether your team is hiring for it now or soon, or who the best person to talk to would be.`,
            ...this.close(lang, true)]);
      case "expand":
        return this.finish(ar
          ? [g, "", spoke ? "بتمنى تكون بخير." : `شفت ${this.theirRolePhrase(b.person.positionPrimary || b.person.positionClean, b.company, lang)}، وحبيت أسألك سؤال سريع.`, "",
            `مهتم بفرص ${role || "شغل"}${at}. بتعرف مين المسؤول عن التوظيف بالفريق التقني عندكم؟ أو إذا عندك 15 دقيقة، بحب أسمع منك كيف الشغل عندكم من جوا.`, "",
            ...this.proof(lang),
            ...this.close(lang, false)]
          : [g, "", spoke ? "Hope you are doing well." : `I came across ${this.theirRolePhrase(b.person.positionPrimary || b.person.positionClean, b.company, lang)} and wanted to ask a quick question.`, "",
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
