import type { Candidate, OutboxItem, OutboxJob } from "../../extension/src/protocol";
import { MAX_BATCH } from "./outreach";
import { asRecord, asString } from "./profile";
import { canonicalSlug, memberIdFrom } from "./text";
import type { Contact } from "./types";

export const MAX_CANDIDATES = MAX_BATCH * 2;

const TEXT_LIMIT = 20_000;
const NOTE_LIMIT = 2000;
const NOT_REPEATABLE = /did not confirm|already sent to this person/i;

export interface MessageDraft {
  key: string;
  slug: string;
  memberId: string;
  name: string;
  text: string;
}

export interface InviteDraft extends Candidate {
  selected: boolean;
}

export interface SendQueue {
  messages: MessageDraft[];
  candidates: InviteDraft[];
  note: string;
}

export function emptyQueue(): SendQueue {
  return { messages: [], candidates: [], note: "" };
}

export function candidateId(c: Pick<Candidate, "slug" | "memberId">): string {
  return c.memberId || c.slug;
}

export function recipientOf(c: Pick<Contact, "slug" | "profileUrl">): Pick<MessageDraft, "slug" | "memberId"> {
  return { slug: c.slug, memberId: c.slug ? "" : memberIdFrom(c.profileUrl) };
}

export function canMessage(c: Pick<Contact, "slug" | "profileUrl">): boolean {
  return candidateId(recipientOf(c)) !== "";
}

function records(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.map(asRecord) : [];
}

export function parseQueue(raw: string | null): SendQueue {
  let source: Record<string, unknown>;
  try {
    source = asRecord(JSON.parse(raw ?? "{}"));
  } catch {
    return emptyQueue();
  }
  const messages = records(source.messages)
    .map((r): MessageDraft => ({ key: asString(r.key, 600), slug: canonicalSlug(asString(r.slug, 600)), memberId: asString(r.memberId, 100), name: asString(r.name, 300), text: asString(r.text, TEXT_LIMIT) }))
    .filter((d) => d.key !== "" && candidateId(d) !== "");
  const candidates = records(source.candidates)
    .map((r): InviteDraft => ({
      slug: asString(r.slug, 600),
      memberId: asString(r.memberId, 100),
      name: asString(r.name, 300),
      headline: asString(r.headline, 300),
      degree: asString(r.degree, 10),
      selected: r.selected === true,
    }))
    .filter((c) => candidateId(c) !== "" && c.name !== "");
  return { messages: messages.slice(0, MAX_BATCH), candidates: candidates.slice(0, MAX_CANDIDATES), note: asString(source.note, NOTE_LIMIT) };
}

function handled(item: OutboxItem): boolean {
  return item.state === "sent" || (item.state === "failed" && NOT_REPEATABLE.test(item.error));
}

export function unsentDrafts<T extends { key: string; text: string }>(drafts: T[], items: OutboxItem[]): T[] {
  const done = new Map(items.filter(handled).map((i) => [i.key, i.text]));
  return drafts.filter((d) => done.get(d.key) !== d.text.trim());
}

export function invitedKeys(job: OutboxJob | null | undefined): Set<string> {
  return new Set(job?.kind === "invite" ? job.items.filter(handled).map((i) => i.key) : []);
}
