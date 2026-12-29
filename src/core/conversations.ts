import { canonicalSlug, cleanProfileUrl, personKey } from "./text";
import type { Contact, Dataset, Party, StoredMessage } from "./types";

type Who = Pick<Contact, "slug" | "fullName">;
export type MatchedBy = "profile URL" | "name match" | "";

export function contactSlugs(dataset: Pick<Dataset, "connections">): Set<string> {
  return new Set(dataset.connections.map((c) => cleanProfileUrl(c.profileUrl).slug).filter(Boolean));
}

export class PersonIndex<T> {
  private readonly bySlug = new Map<string, T[]>();
  private readonly byName = new Map<string, T[]>();
  private readonly byStrangerName = new Map<string, T[]>();

  constructor(private readonly known: ReadonlySet<string>) {}

  add(p: Party, item: T): void {
    const slug = canonicalSlug(p.slug);
    if (slug) push(this.bySlug, slug, item);
    if (slug && this.known.has(slug)) return;
    push(slug ? this.byStrangerName : this.byName, personKey(p.name), item);
  }

  find(c: Who): { items: T[]; matchedBy: MatchedBy } {
    const key = personKey(c.fullName);
    const bySlug = (c.slug && this.bySlug.get(c.slug)) || [];
    const byName = this.byName.get(key) ?? [];
    if (bySlug.length > 0) return { items: byName.length > 0 ? [...new Set([...bySlug, ...byName])] : bySlug, matchedBy: "profile URL" };
    const named = byName.length > 0 ? byName : this.byStrangerName.get(key) ?? [];
    return { items: named, matchedBy: named.length > 0 ? "name match" : "" };
  }
}

function push<T>(map: Map<string, T[]>, key: string, item: T): void {
  if (!key) return;
  const list = map.get(key);
  if (!list) map.set(key, [item]);
  else if (list[list.length - 1] !== item) list.push(item);
}

export class ConversationIndex {
  private readonly people: PersonIndex<StoredMessage>;

  constructor(messages: StoredMessage[], known: ReadonlySet<string> = new Set()) {
    this.people = new PersonIndex(known);
    for (const m of messages) for (const p of m.outgoing ? m.to : [m.from]) this.people.add(p, m);
  }

  find(c: Who): { items: StoredMessage[]; matchedBy: MatchedBy } {
    const { items, matchedBy } = this.people.find(c);
    return { items: [...items].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), matchedBy };
  }

  of(c: Who): StoredMessage[] {
    return this.find(c).items;
  }
}

type Source = Pick<Dataset, "messages" | "connections">;

let cached: { source: Source; index: ConversationIndex } | null = null;

export function conversationIndex({ messages, connections }: Source): ConversationIndex {
  if (cached && cached.source.messages === messages && cached.source.connections === connections) return cached.index;
  const index = new ConversationIndex(messages, contactSlugs({ connections }));
  cached = { source: { messages, connections }, index };
  return index;
}
