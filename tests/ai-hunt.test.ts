import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reviewPost } from "../src/ai/content";
import { analyzeConversation, classifyBatch, generateMessages, hidePrivate, OTHERS_TEXT_RULE } from "../src/ai/features";
import { getApiKey } from "../src/ai/key";
import { chatJson, isFatalError, OpenAiError, postJson, type AiConfig } from "../src/ai/openai";
import { newDraft, type ContentSeries } from "../src/core/content";
import { emptyDataset, mergeExport } from "../src/core/dataset";
import { defaultProfile } from "../src/core/profile";
import type { StoredMessage } from "../src/core/types";
import { importExport } from "../src/io/exportImport";
import { emptyState } from "../src/io/state";
import type { Ctx } from "../src/ui/context";
import { autopilot, designImage, findDraft, seriesDrafts, writeSeries } from "../src/ui/drafts";
import { Store } from "../src/ui/store";
import { renderAi } from "../src/ui/views/ai";
import { sampleFiles } from "./helpers";

vi.mock("../src/io/db", async (original) => ({ ...(await original<typeof import("../src/io/db")>()), saveStoredParts: vi.fn(async () => undefined) }));
vi.mock("../src/io/images", () => ({
  base64Blob: () => new Blob(["x"]),
  prepareImage: async (blob: Blob) => ({ blob, width: 10, height: 10 }),
  storeImage: async () => undefined,
}));

const cfg = (): AiConfig => ({ key: "sk-test", model: "gpt-4.1-mini" });

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function answer(content: unknown, extra: Record<string, unknown> = {}): Response {
  return reply(200, { choices: [{ message: { content: JSON.stringify(content) }, ...extra }] });
}

function fakeCtx(store: Store, busy?: Ctx["busy"]): { ctx: Ctx; toasts: string[] } {
  const toasts: string[] = [];
  const run: Ctx["busy"] = async (_label, task) => task(() => undefined);
  return { ctx: { store, go: () => undefined, toast: (text) => void toasts.push(text), busy: busy ?? run }, toasts };
}

async function sampleStore(): Promise<Store> {
  const state = emptyState();
  state.dataset = mergeExport(emptyDataset(), await importExport(sampleFiles(), "sample"));
  return new Store(state);
}

const message = (content: string): StoredMessage => ({
  id: "1", conversationId: "c", at: "2026-11-01T10:00:00Z", outgoing: false, content, origin: "export",
  from: { name: "Lina", slug: "lina" }, to: [{ name: "Me", slug: "me" }],
});

afterEach(() => vi.unstubAllGlobals());

describe("openai answers", () => {
  it("explains a refusal and a cut off answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, { choices: [{ message: { content: null, refusal: "I can't help" }, finish_reason: "stop" }] })));
    await expect(chatJson(cfg(), "s", "u")).rejects.toThrow("OpenAI رفض هالطلب");
    vi.stubGlobal("fetch", vi.fn(async () => reply(200, { choices: [{ message: { content: '{"text":"half' }, finish_reason: "length" }] })));
    await expect(chatJson(cfg(), "s", "u")).rejects.toThrow("انقطع");
  });

  it("explains a body that is cut in the middle", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"choices":[', { status: 200 })));
    await expect(chatJson(cfg(), "s", "u")).rejects.toThrow("did not return valid JSON");
  });

  it("does not sleep for an hour when the limit resets late", async () => {
    const fetchMock = vi.fn(async () => reply(429, { error: { message: "daily limit", code: "rate_limit_exceeded" } }, { "retry-after": "3600" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(postJson("sk-test", "/x", {})).rejects.toMatchObject({ status: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops right away when cancelled while an error is being read", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async () => {
      controller.abort();
      return reply(500, {}, { "retry-after": "30" });
    }));
    await expect(postJson("sk-test", "/x", {}, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("stops a batch when the account has no active billing", async () => {
    const fetchMock = vi.fn(async () => reply(429, { error: { message: "Your account is not active", code: "billing_not_active" } }));
    vi.stubGlobal("fetch", fetchMock);
    const error = await chatJson(cfg(), "s", "u").catch((e: unknown) => e);
    expect(isFatalError(error)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("what is sent to OpenAI", () => {
  it("hides emails and profile links and keeps other links", () => {
    expect(hidePrivate("راسلني على lina.h@bank.com.jo أو https://www.linkedin.com/in/ACoAAB12?x=1 أو jo.linkedin.com/in/lina وhttps://x.com/jobs"))
      .toBe("راسلني على [email] أو [profile link] أو [profile link] وhttps://x.com/jobs");
  });

  it("sends no email or profile link from messages and headlines", async () => {
    const contact = { ...(await sampleStore()).analysis.contacts[0]!, positionPrimary: "", positionClean: "HR | hr@acme.com" };
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return answer({ summary_ar: "ملخص", message_ar: "أهلين", items: [] });
    }));
    const history = [message(`${"a ".repeat(195)}lina@acme.com https://linkedin.com/in/lina-h`)];
    await analyzeConversation(contact, defaultProfile(), history, cfg(), "2026-11-02");
    await generateMessages(contact, defaultProfile(), history, cfg());
    await classifyBatch([contact], cfg());
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body).not.toMatch(/lina@|acme\.com|linkedin\.com\/in/);
      expect(body).toContain(OTHERS_TEXT_RULE);
    }
  });
});

describe("empty and odd results", () => {
  it("does not save an empty analysis or an empty review", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer({})));
    const contact = { greetingName: "Lina", positionPrimary: "", positionClean: "", companyClean: "" };
    await expect(analyzeConversation(contact, defaultProfile(), [message("hi")], cfg(), "2026-11-02")).rejects.toThrow("empty analysis");
    await expect(reviewPost("post", defaultProfile(), emptyState().content.settings, null, cfg())).rejects.toThrow("empty review");
  });

  it("does not give the first contact a label that has no id", async () => {
    const store = await sampleStore();
    const contact = { ...store.analysis.contacts[0]!, industry: "Unknown" };
    const industry = store.analysis.contacts.find((c) => c.industry !== "Unknown")!.industry;
    vi.stubGlobal("fetch", vi.fn(async () => answer({ items: [{ industry }, { id: "", industry }] })));
    expect(await classifyBatch([contact], cfg())).toEqual({});
    vi.stubGlobal("fetch", vi.fn(async () => answer({ items: [{ id: 0, industry }] })));
    expect((await classifyBatch([contact], cfg()))[contact.id]?.industry).toBe(industry);
  });
});

describe("drafts written by AI", () => {
  const series: ContentSeries = {
    id: "s1", createdAt: "", name: "سلسلة", theme: "", arc: "", audience: "", goal: "", lang: "ar", pillar: "",
    parts: [1, 2].map((n) => ({ title: `P${n}`, hook: "", angle: "", format: "text", why: "" })),
  };

  it("reports the image model that was asked for after a fallback", async () => {
    const store = new Store();
    store.state.content.settings.imageModel = "gpt-image-2.5-flare";
    const draft = newDraft({ text: "نص" });
    store.state.content.drafts = [draft];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      return model === "gpt-image-2.5-flare" ? reply(403, { error: { message: "must be verified to use the model" } }) : reply(200, { data: [{ b64_json: "eA==" }] });
    }));
    const result = await designImage(fakeCtx(store).ctx, cfg(), draft.id, { prompt: "a server" });
    expect(result).toMatchObject({ wanted: "gpt-image-2.5-flare", model: "gpt-image-2.6-flare" });
    expect(store.state.content.settings.imageModel).toBe("gpt-image-2.6-flare");
  });

  it("writes every part of a series when the images fail", async () => {
    const store = new Store();
    store.state.content.series = [series];
    store.state.content.drafts = [1, 2].map((n) => newDraft({ title: `P${n}`, status: "idea", seriesId: "s1", seriesIndex: n }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/images/generations")
      ? reply(403, { error: { message: "must be verified to use the model" } })
      : answer({ text: "منشور", subject: "server" }))));
    const { ctx, toasts } = fakeCtx(store);
    const result = await writeSeries(ctx, cfg(), "s1", true, () => undefined);
    expect(result).toMatchObject({ done: 2, failed: 0 });
    expect(seriesDrafts(ctx, "s1").map((d) => d.text)).toEqual(["منشور", "منشور"]);
    expect(toasts.join()).toContain("في صور ما زبطت");
  });

  it("leaves no duplicate idea when a typed topic fails", async () => {
    const store = new Store();
    vi.stubGlobal("fetch", vi.fn(async () => reply(401, { error: { message: "bad key" } })));
    const options = { topic: "Queues", format: "" as const, image: false, schedule: false };
    await expect(autopilot(fakeCtx(store).ctx, cfg(), options, () => undefined)).rejects.toBeInstanceOf(OpenAiError);
    expect(store.state.content.drafts).toEqual([]);
    vi.stubGlobal("fetch", vi.fn(async () => answer({ text: "منشور" })));
    const { ctx } = fakeCtx(store);
    const done = await autopilot(ctx, cfg(), options, () => undefined);
    expect(findDraft(ctx, done.id)?.text).toBe("منشور");
  });
});

class FakeNode extends EventTarget {
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  className = "";
  value = "";
  checked = false;
  constructor(readonly tag: string, readonly text = "") {
    super();
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  setAttribute(key: string, value: string): void {
    this.attrs[key] = value;
  }
  get all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all)];
  }
  get content(): string {
    return this.text + this.children.map((c) => c.content).join("");
  }
}

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } as unknown as Storage;
}

describe("AI page", () => {
  const OLD_KEY = `sk-${"a".repeat(24)}`;
  const button = (view: FakeNode, text: string): FakeNode => view.all.find((n) => n.tag === "button" && n.content === text)!;

  beforeEach(() => {
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("document", { createElement: (tag: string) => new FakeNode(tag), createTextNode: (text: string) => new FakeNode("#text", text) });
    vi.stubGlobal("window", { localStorage: fakeStorage(), sessionStorage: fakeStorage() });
    window.sessionStorage.setItem("lnt.openai.key", OLD_KEY);
  });

  it("keeps the typed key when the model changes", () => {
    const store = new Store();
    let renders = 0;
    store.subscribe(() => (renders += 1));
    const view = renderAi(fakeCtx(store).ctx) as unknown as FakeNode;
    const model = view.all.find((n) => n.tag === "select")!;
    model.value = "gpt-6.1-terra";
    model.dispatchEvent(new Event("change"));
    expect(store.state.ai.model).toBe("gpt-6.1-terra");
    expect(renders).toBe(0);
  });

  it("does not test the old key when the typed one is not valid", async () => {
    const fetchMock = vi.fn(async () => answer({}));
    vi.stubGlobal("fetch", fetchMock);
    const { ctx, toasts } = fakeCtx(new Store());
    const view = renderAi(ctx) as unknown as FakeNode;
    view.all.find((n) => n.attrs.type === "password")!.value = "wrong";
    button(view, "فحص المفتاح").dispatchEvent(new Event("click"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toasts).toEqual(["المفتاح لازم يبلش بـ sk-"]);
    expect(getApiKey()).toBe(OLD_KEY);
  });

  it("does not call a cancelled batch a failure", async () => {
    const store = await sampleStore();
    for (const c of store.state.dataset.connections) Object.assign(c, { position: "Zzz", company: "Qqq" });
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new DOMException("Aborted", "AbortError");
    }));
    const { ctx, toasts } = fakeCtx(store, async (_label, task, onCancel) => {
      const running = task(() => undefined);
      onCancel?.();
      return running;
    });
    button(renderAi(ctx) as unknown as FakeNode, "صنّفهم").dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toBe("وقفنا بعد 0 من 1. اللي خلص انحفظ.");
  });
});
