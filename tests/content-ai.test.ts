import { afterEach, describe, expect, it, vi } from "vitest";
import { rewritePost, translatePost } from "../src/ai/content";
import { chatJson, chatModelId, DEFAULT_MODEL, isFatalError, verifyModel, type AiConfig } from "../src/ai/openai";
import { emptyContent, isBlankDraft, newDraft, type Draft } from "../src/core/content";
import { defaultProfile } from "../src/core/profile";
import { emptyState } from "../src/io/state";
import { aiErrorText, type Ctx } from "../src/ui/context";
import { addDraft, findDraft, saveImages, scheduleDraft, writeDraft } from "../src/ui/drafts";
import { Store } from "../src/ui/store";

const stored = vi.hoisted(() => ({ count: 0, failAt: 0 }));

vi.mock("../src/io/db", async (original) => ({ ...(await original<typeof import("../src/io/db")>()), saveStoredState: vi.fn(async () => undefined) }));
vi.mock("../src/io/images", () => ({
  base64Blob: () => new Blob(["x"]),
  prepareImage: async (blob: Blob) => ({ blob, width: 10, height: 10 }),
  storeImage: async () => {
    stored.count += 1;
    if (stored.count === stored.failAt) throw new Error("QuotaExceededError");
  },
}));

type Body = Record<string, unknown> & { model: string; messages: Array<{ content: string }> };

const cfg = (model = DEFAULT_MODEL): AiConfig => ({ key: "sk-test", model });
const settings = emptyContent().settings;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

function stubFetch(answer: (body: Body, call: number) => Response): Body[] {
  const bodies: Body[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Body;
    bodies.push(body);
    return answer(body, bodies.length);
  }));
  return bodies;
}

function text(content: string): Response {
  return reply(200, { choices: [{ message: { content } }] });
}

function input(body: Body): Record<string, unknown> {
  return JSON.parse(body.messages[1]!.content) as Record<string, unknown>;
}

function contextWith(...drafts: Draft[]): Ctx {
  const store = new Store(emptyState());
  const ctx: Ctx = { store, go: () => undefined, toast: () => undefined, busy: async (_label, task) => task(() => undefined) };
  for (const d of drafts) addDraft(ctx, d);
  return ctx;
}

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(stored, { count: 0, failAt: 0 });
});

describe("openai models", () => {
  it("moves saved models that OpenAI retired to the default", () => {
    for (const id of ["gpt-4.1-mini", "gpt-4.1", "gpt-4o", "gpt-4o-mini-2024-07-18", "gpt-5", "gpt-5-mini", "", undefined]) expect(chatModelId(id)).toBe(DEFAULT_MODEL);
    for (const id of ["gpt-6.1-terra", "gpt-6.2-sol", "my-tuned-model"]) expect(chatModelId(id)).toBe(id);
  });

  it("drops an option the model rejects and remembers it", async () => {
    const bodies = stubFetch((body) => ("reasoning_effort" in body ? reply(400, { error: { message: "Unsupported parameter: 'reasoning_effort'" } }) : text('```json\n{"a":1}\n```')));
    expect((await chatJson(cfg("gpt-7-test"), "s", "u")).data).toEqual({ a: 1 });
    await chatJson(cfg("gpt-7-test"), "s", "u");
    expect(bodies.map((b) => "reasoning_effort" in b)).toEqual([true, false, false]);
    expect(bodies.every((b) => "response_format" in b)).toBe(true);
  });

  it("keeps the chosen model when the default fails too", async () => {
    stubFetch(() => reply(404, { error: { message: "The model does not exist" } }));
    const config = cfg("gpt-6.2-sol");
    await expect(chatJson(config, "s", "u")).rejects.toMatchObject({ status: 404, model: DEFAULT_MODEL });
    expect(config.model).toBe("gpt-6.2-sol");
  });

  it("stops on a key without permissions and explains it", async () => {
    const bodies = stubFetch(() => reply(401, { error: { message: "You have insufficient permissions for this operation. Missing scopes: model.request" } }));
    const error = await chatJson(cfg("gpt-6.2-sol"), "s", "u").catch((e: unknown) => e);
    expect(isFatalError(error)).toBe(true);
    expect(aiErrorText(error, "x")).toContain("صلاحية");
    expect(bodies).toHaveLength(1);
  });

  it("accepts a working key when the test answer hits its token limit", async () => {
    stubFetch(() => reply(400, { error: { message: "Could not finish the message because max_tokens or model output limit was reached." } }));
    await expect(verifyModel("sk-test", DEFAULT_MODEL)).resolves.toBeUndefined();
    stubFetch(() => reply(401, { error: { message: "Incorrect API key" } }));
    await expect(verifyModel("sk-bad", DEFAULT_MODEL)).rejects.toMatchObject({ status: 401 });
  });
});

describe("content writing", () => {
  it("sends the review fixes with the rewrite", async () => {
    const bodies = stubFetch(() => text('{"text":"Better"}'));
    await rewritePost("improve", "Post", "en", defaultProfile(), settings, null, cfg(), "professional", ["Add a number"]);
    expect(input(bodies[0]!).fixes_to_apply).toEqual(["Add a number"]);
  });

  it("translates slides and poll with the post", async () => {
    const bodies = stubFetch(() => text(JSON.stringify({ title: "ع", text: "Hello", slides: [{ title: "One", body: "First" }], poll_question: "Which?", poll_options: ["A", "B"] })));
    const source = newDraft({ text: "مرحبا", slides: [{ title: "واحد", body: "أول" }], pollQuestion: "أي؟", pollOptions: ["أ", "ب"] });
    const result = await translatePost(source, "en", defaultProfile(), settings, null, cfg());
    expect(input(bodies[0]!).target_lang).toBe("en");
    expect(JSON.stringify(input(bodies[0]!).post)).toContain("واحد");
    expect(result).toMatchObject({ text: "Hello", slides: [{ title: "One", body: "First" }], pollQuestion: "Which?", pollOptions: ["A", "B"] });
  });

  it("sends the current post when it is written again and keeps its slides", async () => {
    const slides = [{ title: "Mine", body: "" }];
    const ctx = contextWith(newDraft({ id: "d1", text: "My own story", format: "carousel", slides, status: "draft" }));
    const bodies = stubFetch(() => text(JSON.stringify({ text: "New text", slides: [{ title: "AI", body: "x" }] })));
    await writeDraft(ctx, cfg(), "d1");
    expect((input(bodies[0]!).brief as Record<string, unknown>).current_post).toBe("My own story");
    expect(findDraft(ctx, "d1")).toMatchObject({ text: "New text", slides });
  });

  it("does not mark an unwritten idea as scheduled", () => {
    const ctx = contextWith(newDraft({ id: "i", text: "hook", status: "idea" }), newDraft({ id: "r", text: "post", status: "ready" }));
    scheduleDraft(ctx, "i", "2027-01-05");
    scheduleDraft(ctx, "r", "2027-01-05");
    expect(findDraft(ctx, "i")).toMatchObject({ status: "idea", scheduledFor: "2027-01-05" });
    expect(findDraft(ctx, "r")?.status).toBe("scheduled");
  });

  it("keeps the images that were stored before a later one failed", async () => {
    const ctx = contextWith(newDraft({ id: "d1", text: "post" }));
    stored.failAt = 2;
    await expect(saveImages(ctx, "d1", [new Blob(["a"]), new Blob(["b"])], { prompt: "", model: "m", source: "ai" })).rejects.toThrow("Quota");
    const saved = Object.keys(ctx.store.state.content.images);
    expect(saved).toHaveLength(1);
    expect(findDraft(ctx, "d1")).toMatchObject({ imageId: saved[0], format: "image" });
  });

  it("knows a draft that nobody wrote in", () => {
    expect(isBlankDraft(newDraft({ status: "draft" }))).toBe(true);
    expect(isBlankDraft(newDraft({ notes: "remember" }))).toBe(false);
  });
});
