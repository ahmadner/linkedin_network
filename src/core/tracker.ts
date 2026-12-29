import type { PlayKind } from "./opportunities";
import { asRecord, asString } from "./profile";
import { STATUSES } from "./tracking";
import type { Contact, StoredMessage } from "./types";

export type OppStage = "idea" | "contacted" | "replied" | "meeting" | "closed";

export const OPP_STAGES: OppStage[] = ["idea", "contacted", "replied", "meeting", "closed"];

export const OPP_STAGE_LABEL: Record<OppStage, string> = {
  idea: "لسا ما بعتت",
  contacted: "تواصلت",
  replied: "ردّوا",
  meeting: "مقابلة أو ترشيح",
  closed: "انتهت",
};

const STAGE_TRACKING: Partial<Record<OppStage, string>> = { contacted: "Message sent", replied: "Replied", meeting: "Meeting booked" };

const PLAY_KINDS: PlayKind[] = ["intro", "direct", "expand", "reconnect", "signal"];
const CLOSED_STATUS = "Closed - no fit";
const MEETING_STATUSES = new Set(["Meeting booked", "Referred"]);

export interface TrackedOpportunity {
  id: string;
  kind: PlayKind;
  contactId: string;
  targetId: string;
  company: string;
  title: string;
  stage: OppStage;
  createdAt: string;
  updatedAt: string;
  stageAt: string;
  draftAr: string;
  draftEn: string;
  draftModel: string;
}

export function newOpportunity(fields: Pick<TrackedOpportunity, "id" | "kind" | "contactId" | "targetId" | "company" | "title"> & Partial<TrackedOpportunity>): TrackedOpportunity {
  const now = new Date().toISOString();
  return { stage: "idea", createdAt: now, updatedAt: now, stageAt: "", draftAr: "", draftEn: "", draftModel: "", ...fields };
}

export function stageRank(stage: OppStage): number {
  return OPP_STAGES.indexOf(stage);
}

export function derivedStage(o: Pick<TrackedOpportunity, "createdAt" | "stage" | "stageAt">, contact: Pick<Contact, "tracking"> | null, history: StoredMessage[]): OppStage {
  if (contact && MEETING_STATUSES.has(contact.tracking.status)) return "meeting";
  const since = o.stageAt || o.createdAt;
  let sent = o.stage === "contacted" ? since : "";
  for (const m of history) {
    if (m.at < since) continue;
    if (m.outgoing) sent ||= m.at;
    else if (sent) return "replied";
  }
  return sent ? "contacted" : "idea";
}

export function effectiveStage(o: TrackedOpportunity, contact: Pick<Contact, "tracking"> | null, history: StoredMessage[]): OppStage {
  if (o.stage === "closed") return "closed";
  const derived = derivedStage(o, contact, history);
  return stageRank(derived) > stageRank(o.stage) ? derived : o.stage;
}

export function trackingStatusFor(stage: OppStage, current: string): string {
  if (stage === "closed") return current;
  const wanted = STAGE_TRACKING[stage] ?? "Not started";
  if (MEETING_STATUSES.has(current)) return stage === "meeting" ? current : wanted;
  if (stage === "idea") return current;
  const order: readonly string[] = STATUSES;
  return current === CLOSED_STATUS || order.indexOf(current) < order.indexOf(wanted) ? wanted : current;
}

export function sanitizeOpportunities(value: unknown): Record<string, TrackedOpportunity> {
  const out: Record<string, TrackedOpportunity> = {};
  for (const [id, raw] of Object.entries(asRecord(value))) {
    const r = asRecord(raw);
    const kind = asString(r.kind, 20) as PlayKind;
    const stage = asString(r.stage, 20) as OppStage;
    const contactId = asString(r.contactId, 700);
    const createdAt = asString(r.createdAt, 40);
    if (id.length > 1500 || !PLAY_KINDS.includes(kind) || !OPP_STAGES.includes(stage) || !contactId || !createdAt) continue;
    out[id] = {
      id,
      kind,
      contactId,
      targetId: asString(r.targetId, 700),
      company: asString(r.company, 300),
      title: asString(r.title, 500),
      stage,
      createdAt,
      updatedAt: asString(r.updatedAt, 40) || createdAt,
      stageAt: asString(r.stageAt, 40),
      draftAr: asString(r.draftAr, 8000),
      draftEn: asString(r.draftEn, 8000),
      draftModel: asString(r.draftModel, 100),
    };
  }
  return out;
}
