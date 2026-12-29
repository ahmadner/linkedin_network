const API = "https://api.openai.com/v1";
const MAX_ATTEMPTS = 4;
const MAX_WAIT_SECONDS = 60;
const BILLING_CODES = new Set(["insufficient_quota", "billing_not_active", "billing_hard_limit_reached"]);
const REFUSED = "OpenAI رفض هالطلب بسبب سياسة المحتوى. عدّل النص أو الوصف وجرّب مرة ثانية.";
const CUT_OFF = "رد الموديل انقطع قبل ما يخلص. قصّر النص أو جرّب موديل ثاني.";

export const DEFAULT_MODEL = "gpt-6-luna";
const RETIRED_MODEL = /^gpt-(4o|4\.1|5)(-mini|-nano)?(-\d{4}-\d{2}-\d{2})?$/;
const REASONING_MODEL = /^gpt-([6-9]|\d{2,})/;
const OPTIONAL_PARAMS = ["response_format", "reasoning_effort"];
const VERIFY_TOKENS = 256;
const rejectedParams = new Map<string, Set<string>>();

export function chatModelId(value: unknown): string {
  const id = typeof value === "string" ? value.trim().slice(0, 100) : "";
  return id && !RETIRED_MODEL.test(id) ? id : DEFAULT_MODEL;
}

export interface AiConfig {
  key: string;
  model: string;
  signal?: AbortSignal;
}

export class OpenAiError extends Error {
  constructor(message: string, readonly status: number, readonly code = "", readonly model = "") {
    super(message);
    this.name = "OpenAiError";
  }
}

export function isScopeError(error: unknown): boolean {
  return error instanceof OpenAiError && (error.status === 401 || error.status === 403) && /missing scopes|insufficient permissions/i.test(error.message);
}

export function isModelAccessError(error: unknown): error is OpenAiError {
  return error instanceof OpenAiError && (error.status === 403 || error.status === 404) && !isScopeError(error) && /model|verif/i.test(error.message);
}

export function isFatalError(error: unknown): error is OpenAiError {
  return error instanceof OpenAiError && (error.status === 401 || isScopeError(error) || error.code === "insufficient_quota" || isModelAccessError(error));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

function headers(key: string): HeadersInit {
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

async function errorFrom(response: Response, model: string): Promise<OpenAiError> {
  let detail = response.statusText;
  let code = "";
  try {
    const body = (await response.json()) as { error?: { message?: string; code?: string } };
    detail = body.error?.message ?? detail;
    code = body.error?.code ?? "";
  } catch {
    detail = response.statusText;
  }
  if (BILLING_CODES.has(code)) code = "insufficient_quota";
  if (code === "moderation_blocked" || code === "content_policy_violation") return new OpenAiError(REFUSED, response.status, code, model);
  const hint = response.status === 401 ? "Invalid API key" : response.status === 429 ? "Rate limit or quota exceeded" : `OpenAI error ${response.status}`;
  return new OpenAiError(`${hint}: ${detail}`, response.status, code, model);
}

export async function postJson(key: string, path: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const body = JSON.stringify(payload);
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${API}${path}`, { method: "POST", headers: headers(key), body, signal: signal ?? null });
    if (response.ok) {
      return (await response.json().catch((error: unknown) => {
        throw error instanceof SyntaxError ? new OpenAiError("The model did not return valid JSON", 502) : error;
      })) as unknown;
    }
    const error = await errorFrom(response, String(payload.model ?? ""));
    const retryable = (response.status === 429 && error.code !== "insufficient_quota") || response.status >= 500;
    const after = Number(response.headers.get("retry-after"));
    if (!retryable || attempt >= MAX_ATTEMPTS || after > MAX_WAIT_SECONDS) throw error;
    await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt, signal);
  }
}

interface Choice {
  finish_reason?: string;
  message?: { content?: string | null; refusal?: string | null };
}

async function complete(key: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<Choice> {
  const data = (await postJson(key, "/chat/completions", payload, signal)) as { choices?: Choice[] };
  return data.choices?.[0] ?? {};
}

function rejectedParam(error: unknown, payload: Record<string, unknown>): string | undefined {
  if (!(error instanceof OpenAiError) || error.status !== 400) return undefined;
  return OPTIONAL_PARAMS.find((name) => name in payload && error.message.includes(name));
}

async function completeFlexible(cfg: AiConfig, model: string, payload: Record<string, unknown>): Promise<Choice> {
  const rejected = rejectedParams.get(model) ?? new Set<string>();
  const accepted = Object.fromEntries(Object.entries(payload).filter(([name]) => !rejected.has(name)));
  try {
    return await complete(cfg.key, accepted, cfg.signal);
  } catch (error) {
    const name = rejectedParam(error, accepted);
    if (!name) throw error;
    rejectedParams.set(model, rejected.add(name));
    return completeFlexible(cfg, model, payload);
  }
}

function parseJson(content: string): unknown {
  return JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")) as unknown;
}

async function completeJson(cfg: AiConfig, model: string, system: string, user: string): Promise<unknown> {
  const choice = await completeFlexible(cfg, model, {
    model,
    response_format: { type: "json_object" },
    ...(REASONING_MODEL.test(model) ? { reasoning_effort: "low" } : {}),
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  });
  if (choice.message?.refusal || choice.finish_reason === "content_filter") throw new OpenAiError(REFUSED, 400, "content_filter");
  if (choice.finish_reason === "length") throw new OpenAiError(CUT_OFF, 502);
  try {
    return parseJson(choice.message?.content ?? "");
  } catch {
    throw new OpenAiError("The model did not return valid JSON", 502);
  }
}

export async function chatJson(cfg: AiConfig, system: string, user: string): Promise<{ data: unknown; model: string }> {
  const model = cfg.model;
  try {
    return { data: await completeJson(cfg, model, system, user), model };
  } catch (error) {
    if (!isModelAccessError(error) || model === DEFAULT_MODEL) throw error;
    const data = await completeJson(cfg, DEFAULT_MODEL, system, user);
    cfg.model = DEFAULT_MODEL;
    return { data, model: DEFAULT_MODEL };
  }
}

export async function verifyModel(key: string, model: string, signal?: AbortSignal): Promise<void> {
  try {
    await complete(key, { model, max_completion_tokens: VERIFY_TOKENS, messages: [{ role: "user", content: "ping" }] }, signal);
  } catch (error) {
    if (!(error instanceof OpenAiError) || !/output limit was reached/i.test(error.message)) throw error;
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>, signal?: AbortSignal): Promise<Array<PromiseSettledResult<R>>> {
  const results: Array<PromiseSettledResult<R>> = [];
  let next = 0;
  let stopped = false;
  const worker = async (): Promise<void> => {
    while (next < items.length && !stopped && !signal?.aborted) {
      const index = next;
      next += 1;
      try {
        results[index] = { status: "fulfilled", value: await fn(items[index]!, index) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
        if (isFatalError(reason)) stopped = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results.filter(Boolean);
}
