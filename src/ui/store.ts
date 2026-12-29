import { todayIso } from "../core/dates";
import { analyze } from "../core/pipeline";
import type { Analysis } from "../core/types";
import { loadStoredParts, loadStoredState, saveStoredParts, STATE_PARTS, type StatePart } from "../io/db";
import { emptyState, reviveState, type AppState } from "../io/state";
import { whenIdle } from "./dom";
import { errorText } from "./errors";

type Listener = () => void;

const SAVE_DELAY_MS = 600;
const CHANNEL = "linkedin-network-state";

function copyPart<K extends StatePart>(from: Partial<AppState>, to: Partial<AppState>, part: K): void {
  to[part] = from[part];
}

export class Store {
  private current: AppState;
  private cached: { analysis: Analysis; today: string } | null = null;
  private readonly listeners = new Set<Listener>();
  private stored: boolean;
  private readonly saved = new Map<StatePart, unknown>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private emitPending = false;
  private channel: BroadcastChannel | null = null;
  loadError = "";
  saveError = "";
  savedAt = "";
  onSaveError: (text: string) => void = () => undefined;

  constructor(initial?: AppState) {
    this.current = initial ?? emptyState();
    this.stored = initial !== undefined;
    this.markSaved(STATE_PARTS);
  }

  static async open(): Promise<Store> {
    let store: Store;
    try {
      const raw = await loadStoredState();
      const state = raw === undefined ? undefined : reviveState(raw);
      if (state === null) throw new Error("ملف البيانات ناقص");
      store = new Store(state);
    } catch (error) {
      store = new Store();
      store.loadError = `ما قدرت أقرأ بياناتك المحفوظة بهاد المتصفح (${errorText(error)}). ما رح أحفظ إشي فوقها. حدّث الصفحة، وإذا ضلت المشكلة ارفع ملف حفظ من صفحة البيانات.`;
      store.saveError = store.loadError;
    }
    store.connect();
    return store;
  }

  get state(): AppState {
    return this.current;
  }

  get analysis(): Analysis {
    const today = todayIso();
    if (this.cached?.today !== today) {
      this.cached = {
        today,
        analysis: analyze({
          dataset: this.current.dataset,
          profile: this.current.profile,
          overrides: this.current.overrides,
          tracking: this.current.tracking,
          log: this.current.log,
          inbox: this.current.inbox,
          aiMessages: this.current.ai.messages,
          aiClassifications: this.current.ai.classifications,
          savedIds: this.savedIds(),
          today,
        }),
      };
    }
    return this.cached.analysis;
  }

  private savedIds(): string[] {
    const { ai, opportunities } = this.current;
    return [
      ...Object.keys(ai.analyses),
      ...Object.keys(ai.templates).map((key) => key.slice(0, key.lastIndexOf("|"))),
      ...Object.values(opportunities).flatMap((o) => [o.contactId, o.targetId]).filter(Boolean),
    ];
  }

  get hasData(): boolean {
    return this.current.dataset.connections.length > 0;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  update(mutate: (state: AppState) => void, options: { recompute?: boolean; emit?: boolean } = {}): void {
    mutate(this.current);
    if (options.recompute !== false) this.cached = null;
    this.persist();
    if (options.emit !== false) this.emit();
  }

  replace(next: AppState): void {
    this.current = next;
    this.cached = null;
    this.loadError = "";
    this.saved.clear();
    this.persist();
    this.emit();
  }

  emit(): void {
    for (const listener of this.listeners) listener();
  }

  async flush(): Promise<boolean> {
    if (this.timer !== undefined || this.saveError) this.saving = this.save();
    await this.saving;
    return !this.saveError && !this.loadError;
  }

  private connect(): void {
    window.addEventListener("pagehide", () => void this.flush());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flush();
    });
    if (typeof BroadcastChannel === "undefined") return;
    this.channel = new BroadcastChannel(CHANNEL);
    this.channel.onmessage = (event: MessageEvent<StatePart[]>) => void this.adopt(event.data);
  }

  private persist(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.saving = this.save();
    }, SAVE_DELAY_MS);
  }

  private token(part: StatePart): unknown {
    return part === "dataset" ? this.current.dataset : JSON.stringify(this.current[part]);
  }

  private markSaved(parts: readonly StatePart[]): void {
    for (const part of parts) this.saved.set(part, this.token(part));
  }

  private async save(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.loadError) return;
    const tokens = STATE_PARTS.map((part) => [part, this.token(part)] as const).filter(([part, token]) => !this.stored || this.saved.get(part) !== token);
    const changed = tokens.map(([part]) => part);
    const parts: Partial<AppState> = {};
    for (const part of changed) copyPart(this.current, parts, part);
    try {
      if (changed.length > 0) await saveStoredParts(parts);
      this.stored = true;
      for (const [part, token] of tokens) this.saved.set(part, token);
      this.saveError = "";
      this.savedAt = new Date().toLocaleTimeString();
      if (changed.length > 0) this.channel?.postMessage(changed);
    } catch (error) {
      const text = errorText(error);
      if (text !== this.saveError) this.onSaveError(text);
      this.saveError = text;
    }
  }

  private async adopt(parts: StatePart[]): Promise<void> {
    if (this.loadError) return;
    const before = new Map(parts.map((part) => [part, this.token(part)]));
    try {
      const stored = reviveState({ ...emptyState(), ...(await loadStoredParts(parts)) });
      if (!stored) return;
      this.stored = true;
      const clean = parts.filter((part) => this.saved.get(part) === this.token(part) && before.get(part) === this.token(part));
      for (const part of clean) copyPart(stored, this.current, part);
      this.markSaved(clean);
      this.cached = null;
      if (this.emitPending) return;
      this.emitPending = true;
      whenIdle(() => {
        this.emitPending = false;
        this.emit();
      });
    } catch (error) {
      this.saveError = errorText(error);
      this.onSaveError(this.saveError);
    }
  }
}
