import { contactSlugs, conversationIndex, PersonIndex, type ConversationIndex } from "./conversations";
import { daysBetween, localDay } from "./dates";
import { slugOf } from "./text";
import type { Contact, ContactHistory, Dataset, HistoryEvent, LogEntry, OutreachMode, StoredInvitation, StoredMessage, Tracking } from "./types";

export function emptyHistory(): ContactHistory {
  return {
    sentByMe: 0,
    received: 0,
    invitationSent: false,
    invitationReceived: false,
    firstContact: null,
    lastContact: null,
    lastDirection: "",
    channels: [],
    sources: [],
  };
}

export function contactedBefore(h: ContactHistory): boolean {
  return h.sentByMe > 0 || h.received > 0 || h.invitationSent || h.invitationReceived;
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

function noteDates(h: ContactHistory, e: AppliedEvent): void {
  if (!e.at) return;
  if (!h.firstContact || e.at < h.firstContact) h.firstContact = e.at;
  if (!h.lastContact || e.at >= h.lastContact) {
    h.lastContact = e.at;
    if (e.outgoing) h.lastDirection = "me -> them";
    else if (e.kind !== "invitation") h.lastDirection = "them -> me";
  }
}

type AppliedEvent = Omit<HistoryEvent, "slug" | "name">;

function apply(h: ContactHistory, e: AppliedEvent): void {
  if (e.kind === "invitation") {
    if (e.outgoing) h.invitationSent = true;
    else h.invitationReceived = true;
  } else if (e.outgoing) h.sentByMe += 1;
  else h.received += 1;
  noteDates(h, e);
  pushUnique(h.channels, e.channel);
  pushUnique(h.sources, e.source);
}

export function awaitingMe(c: Pick<Contact, "history" | "tracking">): boolean {
  return c.history.lastDirection === "them -> me" && c.tracking.status !== "Closed - no fit";
}

export const FOLLOW_UP_AFTER_DAYS = 7;

export function awaitingThem(c: Pick<Contact, "history" | "tracking" | "mode">): boolean {
  return c.mode === "nudge" && c.history.lastDirection !== "them -> me" && c.history.lastDirection !== "done" && c.tracking.status !== "Closed - no fit";
}

export const SENT_STATUSES = new Set(["Note sent", "Message sent", "Follow-up sent", "Replied", "Meeting booked", "Referred"]);
export const REPLIED_STATUSES = new Set(["Replied", "Meeting booked", "Referred"]);

export function trackingEvents(slug: string, name: string, t: Tracking): HistoryEvent[] {
  const events: HistoryEvent[] = [];
  const at = /^\d{4}-\d{2}-\d{2}$/.test(t.dateSent) ? t.dateSent : null;
  const base = { slug, name, source: "tool tracking", channel: "Tracked in tool" };
  if (SENT_STATUSES.has(t.status)) events.push({ ...base, at, outgoing: true, kind: "log" });
  if (t.replied === "Yes" || REPLIED_STATUSES.has(t.status)) {
    events.push({ ...base, at: null, outgoing: false, kind: "log" });
  }
  return events;
}

export function logEvents(entries: LogEntry[]): HistoryEvent[] {
  return entries
    .filter((e) => e.fullName || slugOf(e.profileUrl))
    .map((e) => ({
      slug: slugOf(e.profileUrl),
      name: e.fullName,
      at: /^\d{4}-\d{2}-\d{2}$/.test(e.sentAt) ? e.sentAt : null,
      outgoing: e.outgoing,
      kind: "log" as const,
      source: "outreach log",
      channel: e.channel || "Manual log",
    }));
}

export class HistoryIndex {
  private readonly conversations: ConversationIndex;
  private readonly invitations: PersonIndex<StoredInvitation>;
  private readonly events: PersonIndex<HistoryEvent>;

  constructor(dataset: Dataset, events: HistoryEvent[]) {
    const known = contactSlugs(dataset);
    this.conversations = conversationIndex(dataset);
    this.invitations = new PersonIndex(known);
    this.events = new PersonIndex(known);
    for (const i of dataset.invitations) this.invitations.add(i.counterpart, i);
    for (const e of events) this.events.add(e, e);
  }

  lookup(slug: string, fullName: string): { history: ContactHistory; matchedBy: string } {
    const who = { slug, fullName };
    const invitations = this.invitations.find(who);
    const messages = this.conversations.find(who);
    const events = this.events.find(who);
    const history = emptyHistory();
    for (const i of invitations.items) apply(history, invitationEvent(i));
    for (const m of messages.items) apply(history, messageEvent(m));
    for (const e of events.items) apply(history, e);
    if (history.sentByMe === 0 && invitations.items.some((i) => i.outgoing && i.note.trim())) history.sentByMe = 1;
    const matches = [invitations.matchedBy, messages.matchedBy, events.matchedBy];
    return { history, matchedBy: matches.includes("profile URL") ? "profile URL" : matches.includes("name match") ? "name match" : "" };
  }
}

export function hasMessageData(dataset: Dataset): boolean {
  return dataset.messages.length > 0 || dataset.importMeta.filesFound.includes("messages.csv");
}

function messageEvent(m: StoredMessage): AppliedEvent {
  return {
    at: localDay(m.at) || null,
    outgoing: m.outgoing,
    kind: "message",
    source: m.origin === "linkedin" ? "LinkedIn sync" : "messages.csv",
    channel: "LinkedIn DM",
  };
}

function invitationEvent(i: StoredInvitation): AppliedEvent {
  return {
    at: localDay(i.at) || null,
    outgoing: i.outgoing,
    kind: "invitation",
    source: i.origin === "linkedin" ? "LinkedIn sync" : "Invitations.csv",
    channel: "Invitation",
  };
}

export function outreachMode(h: ContactHistory, today: string, messageData: boolean): { mode: OutreachMode; advice: string; adviceAr: string } {
  if (!contactedBefore(h)) {
    return messageData
      ? { mode: "cold", advice: "First contact - safe to send the introduction", adviceAr: "أول تواصل بينكم. رسالة التعريف مناسبة." }
      : { mode: "cold", advice: "No message history available - check the thread on LinkedIn before sending", adviceAr: "ما في سجل رسائل. افتح المحادثة على LinkedIn وتأكد قبل ما تبعت." };
  }
  const days = h.lastContact ? daysBetween(h.lastContact, today) : null;
  const when = days === null ? "date unknown" : `${days} days ago`;
  const whenAr = days === null ? "تاريخ مش معروف" : `قبل ${days} يوم`;

  if (h.sentByMe > 0 && h.received === 0) {
    if (days !== null && days < FOLLOW_UP_AFTER_DAYS) {
      return { mode: "nudge", advice: `You wrote ${when} and got no reply - do not write again yet, wait at least a week`, adviceAr: `بعتتله ${whenAr} وما رد. لا تبعت هلأ، استنى أسبوع على الأقل.` };
    }
    return { mode: "nudge", advice: `You wrote ${when} and never got a reply - one short nudge only, do not repeat the pitch`, adviceAr: `بعتتله ${whenAr} وما رد أبدًا. ابعت تذكير قصير وحدة بس، بدون ما تعيد العرض.` };
  }
  if (h.received > 0 && h.sentByMe === 0) {
    return { mode: "reconnect", advice: `They wrote to you (${when}) and you did not answer - reply to the existing thread`, adviceAr: `هو حكى معك (${whenAr}) وانت ما رديت. رد على نفس المحادثة.` };
  }
  if (h.sentByMe === 0 && h.received === 0) {
    return h.invitationSent
      ? { mode: "cold", advice: `Only an invitation was sent (${when}), never a message - the introduction is still new to them`, adviceAr: `بعتتله دعوة بس (${whenAr}) بدون رسالة. التعريف لسا جديد عليه.` }
      : { mode: "cold", advice: `They invited you (${when}) but no message was ever exchanged - the introduction is still new to them`, adviceAr: `هو بعتلك دعوة (${whenAr}) بس ما في رسائل. التعريف لسا جديد عليه.` };
  }
  if (days !== null && days <= 60) {
    return { mode: "reconnect", advice: `You spoke ${when} - recent conversation, continue it instead of pitching from scratch`, adviceAr: `حكيتوا ${whenAr}. المحادثة قريبة، كمّلها بدل ما تبلش من الصفر.` };
  }
  return { mode: "reconnect", advice: `You spoke before (${when}) and they replied - reconnect, do not introduce yourself again`, adviceAr: `حكيتوا ${whenAr} وردّ عليك. ارجع احكي معه بدون ما تعرّف عن حالك من جديد.` };
}
