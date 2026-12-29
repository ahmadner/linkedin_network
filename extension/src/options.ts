import type { CollectedConnection, SyncOptions, SyncSince } from "./protocol";

export const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_UNREAD_MS = 14 * DAY_MS;

export function sanitizeOptions(value: Partial<SyncOptions> | undefined): SyncOptions {
  const max = Number(value?.maxConversations);
  return {
    messages: value?.messages !== false,
    photos: value?.photos === true,
    maxConversations: Number.isFinite(max) && max > 0 ? Math.min(max, 20_000) : 3000,
    quick: value?.quick === true,
  };
}

const MAX_KNOWN = 1000;

export function sanitizeSince(value: Partial<SyncSince> | undefined): SyncSince {
  const iso = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 40) : "");
  const since: SyncSince = { newestConnectionAt: iso(value?.newestConnectionAt), newestMessageAt: iso(value?.newestMessageAt) };
  if (value?.companies) {
    const known: unknown[] = Array.isArray(value.companies.known) ? value.companies.known : [];
    since.companies = { all: value.companies.all === true, known: known.filter((s): s is string => typeof s === "string" && s.length <= 600).slice(0, MAX_KNOWN) };
  }
  return since;
}

export function dayBefore(day: string): string {
  const ms = Date.parse(day);
  return Number.isFinite(ms) ? new Date(ms - DAY_MS).toISOString().slice(0, 10) : "";
}

function plainSlug(slug: string): string {
  try {
    return decodeURIComponent(slug).normalize("NFC").toLowerCase();
  } catch {
    return slug.toLowerCase();
  }
}

export function companyTargets(connections: CollectedConnection[], since: SyncSince): CollectedConnection[] {
  if (!since.companies) return [];
  const known = new Set(since.companies.known.map(plainSlug));
  const from = since.companies.all ? "" : dayBefore(since.newestConnectionAt);
  return connections.filter((c) => c.memberId !== "" && !known.has(plainSlug(c.slug)) && c.connectedAt >= from);
}

export function messagesSinceMs(newestMessageAt: string, quick: boolean): number {
  const ms = newestMessageAt ? Date.parse(newestMessageAt) : 0;
  return Number.isFinite(ms) && ms > 0 ? ms - (quick ? HOUR_MS : DAY_MS) : 0;
}

export function withUnread(sinceMs: number, unreadFrom: number, nowMs: number): number {
  return sinceMs > 0 && unreadFrom > 0 ? Math.min(sinceMs, Math.max(unreadFrom, nowMs - MAX_UNREAD_MS)) : sinceMs;
}
