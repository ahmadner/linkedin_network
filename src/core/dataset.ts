import { asRecord, asString, asStringList } from "./profile";
import { canonicalSlug, connectionSlug, personKey, profileKey, splitHeadline } from "./text";
import type { Dataset, ExportImport, ImportMeta, Party, RawConnection, StoredMessage, SyncState } from "./types";

export interface SyncConnection {
  firstName: string;
  lastName: string;
  slug: string;
  headline: string;
  connectedAt: string;
  photo: string;
  companies: string[] | null;
}

export interface SyncMessage {
  id: string;
  conversationId: string;
  at: string;
  from: Party;
  to: Party[];
  content: string;
}

export interface SyncPayload {
  collectedAt: string;
  owner: Party;
  connections: SyncConnection[];
  messages: SyncMessage[];
  notes: string[];
}

export function emptyDataset(): Dataset {
  return {
    owner: { name: "", slug: "", identityMethod: "not determined" },
    connections: [],
    messages: [],
    invitations: [],
    importMeta: { exportImportedAt: "", exportLabel: "", headerFound: [], skippedRows: 0, filesFound: [], filesMissing: [], warnings: [] },
    sync: { lastSyncAt: "", newestConnectionAt: "", newestMessageAt: "", historyAt: "", historyTriedAt: "", companiesAt: "", companiesTriedAt: "" },
    photos: {},
  };
}

const PROFILE_PREFIX = "https://www.linkedin.com/in/";
export const PHOTO_PREFIX = "https://media.licdn.com/";
const SLUG = /^[a-z0-9\-._%]+$/;

export function sanitizePhoto(url: string): string {
  return url.startsWith(PHOTO_PREFIX) && url.length <= 1000 && !/["'\s<>]/.test(url) ? url : "";
}

export function sanitizePhotos(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [slug, url] of Object.entries(input)) {
    const clean = typeof url === "string" ? sanitizePhoto(url) : "";
    if (clean && SLUG.test(slug)) out[slug] = clean;
  }
  return out;
}

export function conversationKey(id: string): string {
  return /,([^,()]+)\)$/.exec(id)?.[1] ?? id;
}

function messageKey(m: { id: string; conversationId: string; at: string }): string {
  const conversation = conversationKey(m.conversationId);
  return conversation ? `${conversation}|${m.at.slice(0, 19)}` : `id|${m.id}`;
}

function sameText(m: { content: string }): string {
  return m.content.replace(/\s+/g, " ").trim();
}

function cleanParty(p: Party): Party {
  const slug = canonicalSlug(p.slug);
  return slug === p.slug ? p : { name: p.name, slug };
}

function ownerTest(owner: Party): (p: Party) => boolean {
  const slug = canonicalSlug(owner.slug);
  const key = personKey(owner.name);
  return (p) => (slug !== "" && p.slug === slug) || (p.slug === "" && key !== "" && personKey(p.name) === key);
}

interface Participants {
  people: Party[];
  group: boolean;
}

function samePerson(a: Party, b: Party): boolean {
  return a.slug && b.slug ? a.slug === b.slug : personKey(a.name) !== "" && personKey(a.name) === personKey(b.name);
}

function withKnownSlug(p: Party, known: Participants | undefined): Party {
  if (p.slug || !known) return p;
  const linked = known.people.filter((q) => q.slug);
  const named = linked.filter((q) => samePerson(p, q));
  const match = named.length === 1 ? named[0] : !known.group && linked.length === 1 ? linked[0] : undefined;
  return match ? { name: p.name || match.name, slug: match.slug } : p;
}

function distinctPeople(list: Party[]): Party[] {
  const out: Party[] = [];
  for (const p of list) if (!out.some((q) => samePerson(p, q))) out.push(p);
  return out;
}

function sameParty(a: Party, b: Party | undefined): boolean {
  return a === b || (a.slug === b?.slug && a.name === b.name);
}

export function repairMessages(dataset: Dataset): Dataset {
  const isOwner = ownerTest(dataset.owner);
  const threads = new Map<string, Participants>();
  const remember = (id: string, p: Party): void => {
    if (!id || isOwner(p) || (!p.slug && !p.name)) return;
    const known = threads.get(id) ?? { people: [], group: false };
    if (!known.people.some((q) => q.slug === p.slug && q.name === p.name)) known.people.push(p);
    threads.set(id, known);
  };
  const cleaned = dataset.messages.map((m) => {
    const id = conversationKey(m.conversationId);
    const from = cleanParty(m.from);
    const to = m.to.map(cleanParty);
    remember(id, from);
    for (const p of to) remember(id, p);
    const known = threads.get(id);
    if (known && to.length > 1) known.group = true;
    return { m, id, from, to, outgoing: m.origin === "linkedin" ? isOwner(from) : m.outgoing };
  });
  for (const known of threads.values()) known.people = distinctPeople(known.people.map((p) => withKnownSlug(p, known)));

  let changed = false;
  const messages = cleaned.map(({ m, id, from: sender, to: recipients, outgoing }) => {
    const known = threads.get(id);
    const link = (p: Party): Party => (isOwner(p) ? p : withKnownSlug(p, known));
    const from = outgoing ? sender : link(sender);
    const to = outgoing && recipients.every(isOwner) ? known?.people ?? recipients : recipients.map(link);
    if (outgoing === m.outgoing && sameParty(from, m.from) && to.length === m.to.length && to.every((p, i) => sameParty(p, m.to[i]))) return m;
    changed = true;
    return { ...m, from, to, outgoing };
  });
  return changed ? { ...dataset, messages } : dataset;
}

function sortMessages(list: StoredMessage[]): StoredMessage[] {
  return list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

const MESSAGES_FILE = "messages.csv";
const INVITATIONS_FILE = "Invitations.csv";

function withKeptFiles(meta: ImportMeta, kept: string[]): ImportMeta {
  return {
    ...meta,
    filesFound: [...meta.filesFound, ...kept],
    filesMissing: meta.filesMissing.filter((name) => !kept.includes(name)),
    warnings: meta.warnings.filter((text) => !kept.some((name) => text.startsWith(name))),
  };
}

export function mergeExport(current: Dataset, imported: ExportImport): Dataset {
  const owner = { ...current.owner };
  const guessed = owner.identityMethod !== "Profile.csv" && owner.identityMethod !== "LinkedIn sync";
  const corrected = guessed && imported.owner.identityMethod === "Profile.csv";
  if (imported.owner.name && (!owner.name || corrected)) {
    owner.name = imported.owner.name;
    owner.identityMethod = imported.owner.identityMethod;
  }
  if (imported.owner.slug && (!owner.slug || corrected)) owner.slug = imported.owner.slug;
  const keepMessages = !imported.meta.filesFound.includes(MESSAGES_FILE);
  const keepInvitations = !imported.meta.filesFound.includes(INVITATIONS_FILE);
  const kept = [
    ...(keepMessages && current.messages.some((m) => m.origin === "export") ? [MESSAGES_FILE] : []),
    ...(keepInvitations && current.invitations.some((i) => i.origin === "export") ? [INVITATIONS_FILE] : []),
  ];

  const knownIds = new Set(imported.messages.map((m) => m.id));
  const knownKeys = new Set(imported.messages.map(messageKey));
  const knownInvites = new Set(imported.invitations.map((i) => i.id));
  return repairMessages({
    owner,
    connections: [...current.connections.filter((c) => c.origin !== "export"), ...imported.connections],
    messages: sortMessages([...current.messages.filter((m) => keepMessages || (m.origin !== "export" && !knownIds.has(m.id) && !knownKeys.has(messageKey(m)))), ...imported.messages]),
    invitations: [...current.invitations.filter((i) => keepInvitations || (i.origin !== "export" && !knownInvites.has(i.id))), ...imported.invitations],
    importMeta: withKeptFiles(imported.meta, kept),
    sync: current.sync,
    photos: current.photos,
  });
}

const DAY_MS = 24 * 60 * 60_000;
const COMPANIES_REFRESH_MS = 30 * DAY_MS;
const MAX_KNOWN_COMPANIES = 500;

function olderThan(at: string, ageMs: number, nowMs: number): boolean {
  const ms = Date.parse(at);
  return !Number.isFinite(ms) || nowMs - ms >= ageMs;
}

export function needsHistory(sync: SyncState, auto: boolean, nowMs: number): boolean {
  if (sync.historyAt) return false;
  return !auto || olderThan(sync.historyTriedAt, DAY_MS, nowMs);
}

export function needsCompanies(sync: SyncState, auto: boolean, nowMs: number): boolean {
  if (!olderThan(sync.companiesAt, COMPANIES_REFRESH_MS, nowMs)) return false;
  return !auto || olderThan(sync.companiesTriedAt, DAY_MS, nowMs);
}

export function knownCompanies(connections: RawConnection[]): string[] {
  return connections
    .filter((c) => c.origin === "linkedin" && c.companies)
    .sort((a, b) => (a.connectedOn < b.connectedOn ? 1 : a.connectedOn > b.connectedOn ? -1 : 0))
    .slice(0, MAX_KNOWN_COMPANIES)
    .map((c) => c.profileUrl.slice(PROFILE_PREFIX.length));
}

function maxIso(a: string, b: string): string {
  return a > b ? a : b;
}

export function mergeSync(current: Dataset, payload: SyncPayload): Dataset {
  const owner = { ...current.owner };
  if (payload.owner.slug) owner.slug = payload.owner.slug;
  if (payload.owner.name && (!owner.name || owner.identityMethod !== "Profile.csv")) {
    owner.name = payload.owner.name;
    owner.identityMethod = owner.identityMethod === "Profile.csv" ? owner.identityMethod : "LinkedIn sync";
  }

  const photos = { ...current.photos };
  const bySlug = new Map<string, RawConnection>();
  for (const c of current.connections) if (c.origin === "linkedin") bySlug.set(profileKey(c.profileUrl) || c.profileUrl, c);
  let newestConnection = current.sync.newestConnectionAt;
  for (const c of payload.connections) {
    const { position, company } = splitHeadline(c.headline);
    const url = `${PROFILE_PREFIX}${c.slug}`;
    const key = profileKey(url);
    const previous = bySlug.get(key);
    const companies = c.companies ?? previous?.companies;
    bySlug.set(key, {
      firstName: c.firstName,
      lastName: c.lastName,
      profileUrl: url,
      email: "",
      company,
      position,
      connectedOn: c.connectedAt || previous?.connectedOn || "",
      origin: "linkedin",
      sourceRow: 0,
      issues: [...(company ? [] : ["missing_company"]), ...(position ? [] : ["missing_position"])],
      ...(companies ? { companies } : {}),
    });
    newestConnection = maxIso(newestConnection, c.connectedAt);
    if (c.photo) photos[c.slug.toLowerCase()] = c.photo;
  }

  const ids = new Set(current.messages.map((m) => m.id));
  const exported = new Set(current.messages.filter((m) => m.origin === "export").map(messageKey));
  const synced = new Set(current.messages.filter((m) => m.origin === "linkedin").map((m) => `${messageKey(m)}|${sameText(m)}`));
  const isOwner = ownerTest(owner);
  const added: StoredMessage[] = [];
  let newestMessage = current.sync.newestMessageAt;
  for (const m of payload.messages) {
    newestMessage = maxIso(newestMessage, m.at);
    const key = messageKey(m);
    const content = `${key}|${sameText(m)}`;
    if (ids.has(m.id) || exported.has(key) || synced.has(content)) continue;
    ids.add(m.id);
    synced.add(content);
    added.push({ ...m, outgoing: isOwner(m.from), origin: "linkedin" });
  }

  return repairMessages({
    owner,
    connections: [...current.connections.filter((c) => c.origin !== "linkedin"), ...bySlug.values()],
    messages: added.length > 0 ? sortMessages([...current.messages, ...added]) : current.messages,
    invitations: current.invitations,
    importMeta: current.importMeta,
    sync: { ...current.sync, lastSyncAt: payload.collectedAt, newestConnectionAt: newestConnection, newestMessageAt: newestMessage },
    photos,
  });
}

function party(value: unknown): Party {
  const r = asRecord(value);
  return { name: asString(r.name, 200).trim(), slug: canonicalSlug(asString(r.slug, 600)) };
}

function memberSlug(id: string, memberId: string): string {
  return connectionSlug(id.trim().toLowerCase() === memberId.toLowerCase() ? memberId : id);
}

export const MAX_COMPANIES = 10;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;

export function sanitizeSyncPayload(input: unknown): SyncPayload {
  const r = asRecord(input);
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  return {
    collectedAt: ISO_DAY.test(asString(r.collectedAt)) ? asString(r.collectedAt, 40) : new Date().toISOString(),
    owner: party(r.owner),
    connections: list(r.connections)
      .map((c) => asRecord(c))
      .map((c) => ({
        firstName: asString(c.firstName, 200).trim(),
        lastName: asString(c.lastName, 200).trim(),
        slug: memberSlug(asString(c.slug, 600), asString(c.memberId, 600)),
        headline: asString(c.headline, 500).trim(),
        connectedAt: ISO_DAY.test(asString(c.connectedAt)) ? asString(c.connectedAt, 10) : "",
        photo: sanitizePhoto(asString(c.photo, 1000)),
        companies: Array.isArray(c.companies) ? asStringList(c.companies, MAX_COMPANIES) : null,
      }))
      .filter((c) => SLUG.test(c.slug.toLowerCase())),
    messages: list(r.messages)
      .map((m) => asRecord(m))
      .map((m) => ({
        id: asString(m.id, 200),
        conversationId: asString(m.conversationId, 300),
        at: ISO_DAY.test(asString(m.at)) ? asString(m.at, 40) : "",
        from: party(m.from),
        to: list(m.to).map(party).slice(0, 50),
        content: asString(m.content, 4000),
      }))
      .filter((m) => m.id && m.at),
    notes: list(r.notes).map((n) => asString(n, 500)).filter(Boolean).slice(0, 50),
  };
}

