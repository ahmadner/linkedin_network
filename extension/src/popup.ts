import { arabicError } from "../../src/ui/errors";
import type { JobResponse, JobStatus, PostsJob, PostsJobResponse } from "./protocol";

declare const __TOOL_URL__: string;

const STATE_TEXT: Record<JobStatus["state"], string> = {
  running: "المزامنة شغّالة…",
  done: "آخر مزامنة خلصت بنجاح",
  error: "المزامنة وقفت بسبب خطأ",
  cancelled: "تم إيقاف المزامنة",
};

const el = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

function render(job: JobStatus | null): void {
  if (!job) {
    el("status").textContent = "ما في مزامنة لسا. افتح الأداة واضغط مزامنة.";
    return;
  }
  el("status").textContent = job.error ? `${STATE_TEXT[job.state]}: ${arabicError(job.error)}` : STATE_TEXT[job.state];
  el("counts").textContent = `أشخاص: ${job.counts.connections} · محادثات: ${job.counts.conversations} · رسائل: ${job.counts.messages}`;
  el("notes").textContent = job.notes.map(arabicError).join(" ");
}

const POSTS_TEXT: Record<PostsJob["state"], string> = {
  running: "بقرأ منشوراتك",
  done: "آخر قراءة للمنشورات",
  error: "قراءة المنشورات وقفت",
  cancelled: "تم إيقاف قراءة المنشورات",
};

function renderPosts(job: PostsJob | null): void {
  el("posts").textContent = job ? `${POSTS_TEXT[job.state]}: ${job.counts.posts} منشور${job.error ? ` (${arabicError(job.error)})` : ""}` : "";
}

async function refresh(): Promise<void> {
  try {
    await show();
  } catch {
    el("status").textContent = "الإضافة ما ردّت. سكّر هالنافذة وافتحها مرة ثانية.";
  }
}

async function cancel(): Promise<void> {
  await Promise.allSettled([chrome.runtime.sendMessage({ type: "cancel" }), chrome.runtime.sendMessage({ type: "posts-cancel" })]);
  await refresh();
}

async function show(): Promise<void> {
  const response = (await chrome.runtime.sendMessage({ type: "status" })) as JobResponse | undefined;
  render(response?.job ?? null);
  const posts = (await chrome.runtime.sendMessage({ type: "posts-status" })) as PostsJobResponse | undefined;
  renderPosts(posts?.job ?? null);
  el("cancel").hidden = response?.job?.state !== "running" && posts?.job?.state !== "running";
}

el("open").addEventListener("click", () => void chrome.tabs.create({ url: __TOOL_URL__ }));
el("cancel").addEventListener("click", () => void cancel());
void refresh();
setInterval(() => void refresh(), 2000);
