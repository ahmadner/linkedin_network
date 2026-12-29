type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Array<Child | Child[]>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === "class") el.className = String(value);
    else if (key === "value" && "value" in el) (el as HTMLInputElement).value = String(value);
    else if (key === "checked" && "checked" in el) (el as HTMLInputElement).checked = Boolean(value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: Array<Child | Child[]>): void {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";

export interface FocusMark {
  signature: string;
  index: number;
  path: number[];
  selection: [number, number] | null;
}

function signature(el: Element): string {
  const text = /^(BUTTON|A|SUMMARY)$/.test(el.tagName) || el.getAttribute("role") === "tab" ? (el.textContent ?? "").trim().slice(0, 60) : "";
  const label = el.closest("label")?.querySelector(".field-label")?.textContent ?? "";
  return [el.tagName, el.id, el.getAttribute("type"), el.getAttribute("role"), el.getAttribute("name"), el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("data-key"), label, text].join("|");
}

function pathOf(root: Element, el: Element): number[] {
  const path: number[] = [];
  for (let node: Element | null = el; node && node !== root; node = node.parentElement) {
    path.unshift(node.parentElement ? [...node.parentElement.children].indexOf(node) : 0);
  }
  return path;
}

function atPath(root: Element, path: number[]): Element | null {
  let node: Element | null = root;
  for (const i of path) node = node?.children[i] ?? null;
  return node;
}

export function markFocus(root: Element): FocusMark | null {
  const active = document.activeElement;
  if (!active || active === root || !root.contains(active)) return null;
  const sig = signature(active);
  const same = [...root.querySelectorAll(FOCUSABLE)].filter((el) => signature(el) === sig);
  const field = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  let selection: [number, number] | null = null;
  try {
    selection = field && field.selectionStart !== null ? [field.selectionStart, field.selectionEnd ?? field.selectionStart] : null;
  } catch {
    selection = null;
  }
  return { signature: sig, index: same.indexOf(active), path: pathOf(root, active), selection };
}

export function restoreFocus(root: Element, mark: FocusMark): void {
  if (root.contains(document.activeElement) && document.activeElement !== root) return;
  const same = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => signature(el) === mark.signature);
  const byPath = atPath(root, mark.path);
  const target = same[mark.index] ?? same[0] ?? (byPath instanceof HTMLElement && byPath.matches(FOCUSABLE) ? byPath : null);
  if (!target) {
    if (root instanceof HTMLElement && root.hasAttribute("tabindex")) root.focus({ preventScroll: true });
    return;
  }
  target.focus({ preventScroll: true });
  if (mark.selection && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    try {
      target.setSelectionRange(...mark.selection);
    } catch {
      return;
    }
  }
}

export function replace(parent: Element, ...children: Array<Child | Child[]>): void {
  const mark = markFocus(parent);
  parent.replaceChildren();
  append(parent, children);
  if (mark) restoreFocus(parent, mark);
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const FIELDS = "input, textarea, select";
const PLAIN_INPUTS = new Set(["button", "checkbox", "color", "file", "radio", "range", "reset", "submit"]);
const USER_EVENTS = new Set(["change", "close", "search", "submit"]);

export function fromUser(): boolean {
  const event = window.event;
  return event instanceof UIEvent || (event !== undefined && USER_EVENTS.has(event.type));
}

function isTyped(el: Element): el is Field {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !PLAIN_INPUTS.has(el.type);
}

function labelsAround(el: Element): string {
  const names: string[] = [];
  for (let node: Element | null = el; node; node = node.parentElement) {
    const label = node.getAttribute("aria-label") ?? document.getElementById(node.getAttribute("aria-labelledby") ?? "")?.textContent;
    if (label) names.push(label);
  }
  const pressed = [...(el.closest("section")?.querySelectorAll('[aria-pressed="true"]') ?? [])].map((b) => b.textContent ?? "");
  return [...names, ...pressed].join("|").replace(/[\d,]+/g, "");
}

function keyed<T extends Element>(items: T[], keyOf: (item: T) => string): Map<string, T> {
  const seen = new Map<string, number>();
  return new Map(items.map((item) => {
    const key = keyOf(item);
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    return [`${key}#${index}`, item];
  }));
}

function commitWhenLeft(el: Field): void {
  let changed = false;
  el.addEventListener("change", () => (changed = true), { once: true });
  el.addEventListener("blur", () => {
    if (!changed && el.isConnected) el.dispatchEvent(new Event("change", { bubbles: true }));
  }, { once: true });
}

function stopEvent(e: Event): void {
  e.stopImmediatePropagation();
}

export class ViewHost {
  private readonly values = new WeakMap<Field, string>();
  private readonly opened = new WeakMap<HTMLDetailsElement, boolean>();

  constructor(private readonly root: HTMLElement) {}

  private fields(): Map<string, Field> {
    return keyed([...this.root.querySelectorAll(FIELDS)].filter(isTyped), signature);
  }

  private details(): Map<string, HTMLDetailsElement> {
    return keyed([...this.root.querySelectorAll("details")], (el) => `${labelsAround(el)}|${el.querySelector("summary")?.textContent ?? ""}`);
  }

  private scrollers(): Map<string, Element> {
    return keyed([...this.root.querySelectorAll("*")], (el) => `${el.tagName}.${el.className}`);
  }

  private pending(el: Field): boolean {
    return el.value !== (this.values.get(el) ?? "");
  }

  commit(): void {
    const el = document.activeElement;
    if (el && this.root.contains(el) && isTyped(el) && !(el instanceof HTMLSelectElement) && this.pending(el)) el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  show(view: Node, same: boolean, keepTyped: boolean): void {
    const typed = keepTyped ? [...this.fields()].filter(([, el]) => this.pending(el)) : [];
    const active = document.activeElement;
    const toggled = same ? [...this.details()].filter(([, el]) => el.open !== (this.opened.get(el) ?? false)) : [];
    const scrolled = same ? [...this.scrollers()].filter(([, el]) => el.scrollTop !== 0 || el.scrollLeft !== 0).map(([key, el]) => ({ key, labels: labelsAround(el), top: el.scrollTop, left: el.scrollLeft })) : [];
    const mark = markFocus(this.root);
    this.root.classList.toggle("settled", same && this.root.querySelector(".drawer") !== null);

    const quiet = ["change", "blur", "focusout"];
    for (const type of quiet) this.root.addEventListener(type, stopEvent, true);
    this.root.replaceChildren(view);
    for (const type of quiet) this.root.removeEventListener(type, stopEvent, true);

    const fields = this.fields();
    for (const el of fields.values()) this.values.set(el, el.value);
    const details = this.details();
    for (const el of details.values()) this.opened.set(el, el.open);

    for (const [key, old] of typed) {
      const next = fields.get(key);
      if (!next || next.value !== (this.values.get(old) ?? "")) continue;
      next.value = old.value;
      if (old === active) commitWhenLeft(next);
    }
    for (const [key, old] of toggled) {
      const next = details.get(key);
      if (next) next.open = old.open;
    }
    if (scrolled.length > 0) {
      const scrollers = this.scrollers();
      for (const { key, labels, top, left } of scrolled) {
        const next = scrollers.get(key);
        if (next && labelsAround(next) === labels) next.scrollTo({ top, left, behavior: "instant" });
      }
    }
    if (mark) restoreFocus(this.root, mark);
  }
}

export function keepTabInside(panel: HTMLElement): void {
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
    const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.checkVisibility());
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) return;
    const from = document.activeElement;
    if (e.shiftKey ? from !== first && from !== panel : from !== last) return;
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  });
}

export function liveCount(): HTMLElement {
  return h("p", { class: "sr-only", role: "status" });
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = h("a", { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function pickFiles(accept: string, multiple = false): Promise<File[]> {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept, multiple });
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.click();
  });
}

export function field(label: string, control: HTMLElement, hint?: string): HTMLLabelElement {
  return h("label", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("small", { class: "hint" }, hint) : null);
}

export function textInput(value: string, onChange: (v: string) => void, attrs: Attrs = {}): HTMLInputElement {
  const input = h("input", { type: "text", value, ...attrs });
  input.addEventListener("change", () => onChange(input.value));
  return input;
}

export function numberInput(value: number, onChange: (v: number) => void, attrs: Attrs = {}): HTMLInputElement {
  const input = h("input", { type: "number", value: String(value), ...attrs });
  input.addEventListener("change", () => {
    const n = Number(input.value);
    if (Number.isFinite(n)) onChange(n);
  });
  return input;
}

export function textArea(value: string, onChange: (v: string) => void, attrs: Attrs = {}): HTMLTextAreaElement {
  const area = h("textarea", { rows: 3, ...attrs });
  area.value = value;
  area.addEventListener("change", () => onChange(area.value));
  return area;
}

export function select(options: Array<[string, string]>, value: string, onChange: (v: string) => void, attrs: Attrs = {}): HTMLSelectElement {
  const el = h("select", attrs, options.map(([v, label]) => h("option", { value: v, selected: v === value }, label)));
  el.addEventListener("change", () => onChange(el.value));
  return el;
}

export function isEditing(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  return el instanceof HTMLInputElement && !PLAIN_INPUTS.has(el.type);
}

export function whenIdle(task: () => void): void {
  if (!isEditing()) {
    task();
    return;
  }
  document.addEventListener("focusout", () => setTimeout(() => whenIdle(task), 0), { once: true });
}

export function fmtNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export interface TabItem {
  id: string;
  label: Child | Child[];
}

export function tabList(prefix: string, label: string, items: TabItem[], current: string, onSelect: (id: string) => void, attrs: Attrs = {}): HTMLDivElement {
  const tabId = (id: string): string => `${prefix}-tab-${id}`;
  const choose = (id: string): void => {
    onSelect(id);
    requestAnimationFrame(() => document.getElementById(tabId(id))?.focus());
  };
  const list = h("div", { ...attrs, role: "tablist", "aria-label": label }, items.map((item) => h("button", {
    type: "button",
    role: "tab",
    id: tabId(item.id),
    "aria-selected": String(item.id === current),
    "aria-controls": `${prefix}-panel`,
    tabindex: item.id === current ? 0 : -1,
    class: item.id === current ? "active" : null,
    onclick: () => choose(item.id),
  }, item.label)));
  list.addEventListener("keydown", (e) => {
    const index = items.findIndex((item) => item.id === current);
    const rtl = getComputedStyle(list).direction === "rtl";
    const step = e.key === "ArrowRight" ? (rtl ? -1 : 1) : e.key === "ArrowLeft" ? (rtl ? 1 : -1) : 0;
    const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : step ? (index + step + items.length) % items.length : -1;
    if (next < 0 || !items[next]) return;
    e.preventDefault();
    choose(items[next].id);
  });
  return list;
}

export function tabPanel(prefix: string, current: string, className: string, ...children: Array<Child | Child[]>): HTMLDivElement {
  return h("div", { role: "tabpanel", id: `${prefix}-panel`, "aria-labelledby": `${prefix}-tab-${current}`, tabindex: 0, class: className }, ...children);
}
