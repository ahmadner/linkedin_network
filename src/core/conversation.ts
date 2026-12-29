import { sameMoment } from "./inbox";
import type { ConversationAnalysis, ConversationStage, ConversationTone, StoredMessage } from "./types";

export const STAGES: ConversationStage[] = ["intro", "in_progress", "opportunity", "waiting_them", "waiting_me", "gone_cold", "closed"];
export const TONES: ConversationTone[] = ["positive", "neutral", "negative"];

export const ANALYZED_MESSAGES = 20;

export const STAGE_LABEL: Record<ConversationStage, string> = {
  intro: "تعارف",
  in_progress: "نقاش مستمر",
  opportunity: "في فرصة",
  waiting_them: "بانتظار ردهم",
  waiting_me: "بانتظار ردك",
  gone_cold: "بردت",
  closed: "انتهت",
};

export const TONE_LABEL: Record<ConversationTone, string> = { positive: "إيجابية", neutral: "عادية", negative: "سلبية" };

export function isStale(analysis: ConversationAnalysis, history: StoredMessage[]): boolean {
  const last = history[history.length - 1];
  if (!sameMoment(analysis.lastMessageAt, last?.at ?? "")) return true;
  return analysis.messageCount < ANALYZED_MESSAGES && analysis.messageCount !== history.length;
}

export function awaitingMyReply(history: StoredMessage[]): boolean {
  const last = history[history.length - 1];
  return Boolean(last && !last.outgoing);
}

const ARABIC_WORD = /[\u0600-\u06FF]+/g;
const LATIN_WORD = /[A-Za-z]+/g;
const URL_TEXT = /https?:\/\/\S+/g;
const MIXED_RATIO = 3;

export function textDir(text: string): "rtl" | "ltr" {
  const plain = text.replace(URL_TEXT, " ");
  const arabic = plain.match(ARABIC_WORD)?.length ?? 0;
  const latin = plain.match(LATIN_WORD)?.length ?? 0;
  if (arabic === 0) return "ltr";
  const startsArabic = plain.search(ARABIC_WORD) < plain.search(LATIN_WORD);
  return arabic > latin || (startsArabic && arabic * MIXED_RATIO >= latin) ? "rtl" : "ltr";
}
