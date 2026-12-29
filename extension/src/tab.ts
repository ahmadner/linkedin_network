export type TabOwner = "sync" | "outbox" | "posts";

export class StopError extends Error {}
export class AuthError extends Error {}
export class AccessError extends Error {}
export class ChallengeError extends Error {}
export class RateLimitError extends Error {}

export const isFatal = (error: unknown): boolean =>
  error instanceof StopError || error instanceof AuthError || error instanceof AccessError || error instanceof ChallengeError || error instanceof RateLimitError;

export const FEED_URL = "https://www.linkedin.com/feed/";
const LINKEDIN_PAGES = "https://www.linkedin.com/*";
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 60_000;
const PAUSE_STEP_MS = 5000;
const TAB_KEY = "tab:";
const SIGNED_OUT = "Not signed in to LinkedIn in this browser (or the session expired). Sign in and try again.";

async function pause(ms: number, stop?: () => boolean): Promise<void> {
  for (let left = ms; left > 0 && !stop?.(); left -= PAUSE_STEP_MS) {
    await sleep(Math.min(PAUSE_STEP_MS, left));
    await chrome.runtime.getPlatformInfo();
  }
}

async function waitForTab(tabId: number): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") return;
    await sleep(500);
  }
}

async function requireAccess(): Promise<void> {
  if (await chrome.permissions.contains({ origins: [LINKEDIN_PAGES] })) return;
  throw new AccessError("The extension has no access to linkedin.com. Allow it in the extension settings of this browser, then try again.");
}

export async function openTab(url: string, owner: TabOwner): Promise<number> {
  const tab = await chrome.tabs.create({ url, active: false });
  if (tab.id === undefined) throw new Error("Could not open a LinkedIn tab");
  await chrome.storage.session.set({ [`${TAB_KEY}${tab.id}`]: owner });
  await waitForTab(tab.id);
  await sleep(3000);
  return tab.id;
}

export async function linkedinTab(url: string, owner: TabOwner): Promise<number> {
  await requireAccess();
  const opened = await chrome.storage.session.get(null);
  const tabs = await chrome.tabs.query({ url: LINKEDIN_PAGES });
  const existing = tabs.find((t) =>
    t.id !== undefined && t.status === "complete" && !t.discarded && !t.frozen
    && (opened[`${TAB_KEY}${t.id}`] ?? owner) === owner
    && (url === FEED_URL || (t.url ?? "").startsWith(url)));
  return existing?.id ?? openTab(url, owner);
}

export async function closeTabs(owner: TabOwner): Promise<void> {
  const stored = await chrome.storage.session.get(null);
  const keys = Object.keys(stored).filter((key) => key.startsWith(TAB_KEY) && stored[key] === owner);
  await chrome.storage.session.remove(keys);
  await Promise.all(keys.map((key) => chrome.tabs.remove(Number(key.slice(TAB_KEY.length))).catch(() => undefined)));
}

async function usableTab(tabId: number, owner: TabOwner | undefined): Promise<number> {
  if (!owner) return tabId;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  return tab?.url?.startsWith("https://www.linkedin.com/") && !tab.discarded && !tab.frozen ? tabId : linkedinTab(FEED_URL, owner);
}

interface PageResult {
  status: number;
  url: string;
  body: unknown;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: string;
  stop?: () => boolean;
  retry?: boolean;
  owner?: TabOwner;
}

async function fetchInPage(tabId: number, url: string, method: string, payload: string | null): Promise<PageResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("LinkedIn tab did not answer")), REQUEST_TIMEOUT_MS);
  });
  const answer = chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    args: [url, method, payload],
    func: async (target: string, verb: string, payload: string | null): Promise<PageResult> => {
      const token = /JSESSIONID="?([^";]+)/.exec(document.cookie)?.[1];
      if (!token) return { status: 401, url: target, body: null };
      const graphql = target.includes("/graphql");
      const headers: Record<string, string> = {
        "csrf-token": token,
        "x-restli-protocol-version": "2.0.0",
        "x-li-lang": "en_US",
        accept: graphql ? "application/graphql" : verb === "POST" ? "application/json" : "application/vnd.linkedin.normalized+json+2.1",
      };
      if (payload !== null) headers["content-type"] = "text/plain;charset=UTF-8";
      const response = await fetch(target, { method: verb, credentials: "include", headers, body: payload });
      const text = await response.text().catch((error: unknown) => {
        if (verb === "GET") throw error;
        return "";
      });
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      return { status: response.status, url: response.url, body };
    },
  });
  try {
    const [injection] = await Promise.race([answer, timeout]);
    const result = injection?.result as PageResult | undefined;
    if (!result) throw new Error("LinkedIn tab did not answer");
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function pageRequest(tabId: number, url: string, options: RequestOptions = {}): Promise<unknown> {
  const method = options.method ?? "GET";
  const canRetry = options.retry !== false && method === "GET";
  for (let attempt = 0; ; attempt += 1) {
    if (options.stop?.()) throw new StopError("cancelled");
    let result: PageResult;
    try {
      result = await fetchInPage(await usableTab(tabId, options.owner), url, method, options.body ?? null);
    } catch (error) {
      if (!canRetry || attempt >= MAX_RETRIES) throw error;
      await pause(10_000 * (attempt + 1), options.stop);
      continue;
    }
    if (result.status === 999 || result.url.includes("/checkpoint/") || result.url.includes("/authwall")) {
      throw new ChallengeError("LinkedIn asked for a security check. Open linkedin.com, finish the check, and wait a day before sending again.");
    }
    if (/^https:\/\/www\.linkedin\.com\/(?:uas\/)?login\b/.test(result.url)) throw new AuthError(SIGNED_OUT);
    if (result.status >= 200 && result.status < 300) {
      if (method === "GET" && result.body === null) throw new Error(`LinkedIn answered ${result.status} without data for ${url.split("?")[0]}`);
      return result.body;
    }
    if (result.status === 403 && method === "POST") throw new AccessError("LinkedIn refused this send. Try it by hand on linkedin.com before using the list again.");
    if (result.status === 401 || result.status === 403) throw new AuthError(SIGNED_OUT);
    if ((result.status === 429 || result.status >= 500) && canRetry && attempt < MAX_RETRIES) {
      await pause(30_000 * (attempt + 1), options.stop);
      continue;
    }
    if (result.status === 429) throw new RateLimitError("LinkedIn says there are too many requests. Wait a day before trying again.");
    throw new Error(`LinkedIn answered ${result.status} for ${url.split("?")[0]}`);
  }
}

export async function resourceUrls(tabId: number): Promise<string[]> {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => performance.getEntriesByType("resource").map((e) => e.name),
  });
  return (injection?.result as string[] | undefined) ?? [];
}

export async function messengerQueryNames(tabId: number): Promise<Record<string, string>> {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: async (): Promise<Record<string, string>> => {
      const documents = [document];
      for (const frame of Array.from(document.querySelectorAll("iframe"))) {
        try {
          if (frame.contentDocument) documents.push(frame.contentDocument);
        } catch {
          continue;
        }
      }
      const sources = new Set(documents.flatMap((d) => Array.from(d.querySelectorAll<HTMLScriptElement>("script[src]"), (s) => s.src)));
      const found: Record<string, string> = {};
      await Promise.all([...sources].filter((src) => src.startsWith("https://static.licdn.com/")).map(async (src) => {
        try {
          const text = await (await fetch(src)).text();
          for (const m of text.matchAll(/id:"(messenger(?:Conversations|Messages)\.[0-9a-f]+)",typeName:"[^"]*",name:"([^"]+)"/g)) found[m[2]!] = m[1]!;
        } catch {
          return;
        }
      }));
      return found;
    },
  });
  return (injection?.result as Record<string, string> | undefined) ?? {};
}
