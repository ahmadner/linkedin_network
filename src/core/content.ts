import { asNumber, asRecord, asString, asStringList } from "./profile";

export type PostOrigin = "export" | "manual" | "sync";
export type DraftStatus = "idea" | "draft" | "ready" | "scheduled" | "published";
export type PostFormat = "text" | "image" | "carousel" | "poll" | "video" | "article";
export type ContentLang = "ar" | "en";

export const POST_LIMIT = 3000;
export const FOLD_AT = 210;
export const DRAFT_STATUSES: DraftStatus[] = ["idea", "draft", "ready", "scheduled", "published"];
export const POST_FORMATS: PostFormat[] = ["text", "image", "carousel", "poll", "video", "article"];

export const STATUS_LABEL: Record<DraftStatus, string> = { idea: "أفكار", draft: "مسودات", ready: "جاهزة", scheduled: "مجدولة", published: "منشورة" };
export const FORMAT_LABEL: Record<PostFormat, string> = { text: "نص", image: "صورة", carousel: "كاروسيل", poll: "استطلاع", video: "فيديو", article: "مقال" };
export const LANG_LABEL: Record<ContentLang, string> = { ar: "عربي", en: "English" };
export const WEEKDAYS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

export interface PostMetrics {
  impressions: number;
  reactions: number;
  comments: number;
  reposts: number;
}

export interface Post {
  id: string;
  at: string;
  text: string;
  url: string;
  sharedUrl: string;
  media: string;
  origin: PostOrigin;
  metrics: PostMetrics | null;
}

export interface DraftVersion {
  at: string;
  text: string;
  source: string;
}

export interface Slide {
  title: string;
  body: string;
}

export interface Draft {
  id: string;
  title: string;
  text: string;
  lang: ContentLang;
  format: PostFormat;
  pillar: string;
  status: DraftStatus;
  scheduledFor: string;
  hashtags: string[];
  imageId: string;
  imagePrompt: string;
  notes: string;
  slides: Slide[];
  pollQuestion: string;
  pollOptions: string[];
  imageText: string;
  seriesId: string;
  seriesIndex: number;
  versions: DraftVersion[];
  createdAt: string;
  updatedAt: string;
  publishedAt: string;
  publishedUrl: string;
}

export interface ContentIdea {
  title: string;
  hook: string;
  pillar: string;
  format: PostFormat;
  lang: ContentLang;
  why: string;
}

export interface ContentPillar {
  name: string;
  description: string;
  share: number;
}

export interface ContentStrategy {
  model: string;
  generatedAt: string;
  postsAnalyzed: number;
  summary: string;
  voice: string;
  audience: string;
  pillars: ContentPillar[];
  works: string[];
  improve: string[];
  cadence: string;
  bestDays: string[];
  ideas: ContentIdea[];
}

export interface ImageMeta {
  id: string;
  draftId: string;
  prompt: string;
  model: string;
  createdAt: string;
  width: number;
  height: number;
  source: "ai" | "upload";
}

export type ImageQuality = "low" | "medium" | "high";
export type ImageAspect = "square" | "portrait" | "landscape";

export interface ContentSettings {
  postsPerWeek: number;
  defaultLang: ContentLang;
  pillars: string[];
  hashtags: string[];
  imageModel: string;
  imageQuality: ImageQuality;
  imageStyle: string;
  imageAspect: ImageAspect;
  imageCount: number;
  brandColors: string;
}

export interface SeriesPart {
  title: string;
  hook: string;
  angle: string;
  format: PostFormat;
  why: string;
}

export interface ContentSeries {
  id: string;
  name: string;
  theme: string;
  arc: string;
  audience: string;
  goal: string;
  lang: ContentLang;
  pillar: string;
  parts: SeriesPart[];
  createdAt: string;
}

export interface ContentState {
  posts: Post[];
  drafts: Draft[];
  strategy: ContentStrategy | null;
  images: Record<string, ImageMeta>;
  settings: ContentSettings;
  series: ContentSeries[];
  postsSyncedAt: string;
}

export const DEFAULT_IMAGE_MODEL = "gpt-image-2.6-flare";
export const IMAGE_MODELS = [DEFAULT_IMAGE_MODEL, "gpt-image-2.6-sunburst", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst"];
export const IMAGE_QUALITIES: ImageQuality[] = ["low", "medium", "high"];
export const IMAGE_ASPECTS: ImageAspect[] = ["portrait", "square", "landscape"];
export const MAX_IMAGE_COUNT = 4;
const IMAGE_MODEL_ID = /^(gpt-image|chatgpt-image)-[\w.-]{1,40}$/;
const RETIRED_IMAGE_MODEL = /^gpt-image-(1|1\.5|1-mini|2)(-\d{4}-\d{2}-\d{2})?$/;

export function imageModelId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  return IMAGE_MODEL_ID.test(id) && !RETIRED_IMAGE_MODEL.test(id) ? id : DEFAULT_IMAGE_MODEL;
}

export function defaultImageSettings(): Pick<ContentSettings, "imageModel" | "imageQuality" | "imageStyle" | "imageAspect" | "imageCount" | "brandColors"> {
  return { imageModel: DEFAULT_IMAGE_MODEL, imageQuality: "medium", imageStyle: "editorial", imageAspect: "portrait", imageCount: 2, brandColors: "" };
}
export const MAX_VERSIONS = 30;
export const MAX_SERIES_PARTS = 12;
const MAX_DRAFT_CHARS = 120_000;

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function localDay(at: string): string {
  const d = new Date(at);
  return at.length <= 10 || Number.isNaN(d.getTime()) ? at.slice(0, 10) : dayKey(d);
}

export function localStamp(at: string): string {
  const d = new Date(at);
  if (at.length <= 10 || Number.isNaN(d.getTime())) return at.slice(0, 16).replace("T", " ");
  return `${dayKey(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function clip(text: string, max: number): string {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
}

export function searchFold(text: string): string {
  return text.normalize("NFKD").replace(/[\p{M}ـ]/gu, "").toLowerCase().replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
}

export function emptyContent(): ContentState {
  return {
    posts: [],
    drafts: [],
    strategy: null,
    images: {},
    series: [],
    postsSyncedAt: "",
    settings: { postsPerWeek: 2, defaultLang: "ar", pillars: [], hashtags: [], ...defaultImageSettings() },
  };
}

export function newId(prefix: string): string {
  const random = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${random.replace(/-/g, "").slice(0, 16)}`;
}

export function newDraft(patch: Partial<Draft> = {}, lang: ContentLang = "ar"): Draft {
  const now = new Date().toISOString();
  return {
    id: newId("d"),
    title: "",
    text: "",
    lang,
    format: "text",
    pillar: "",
    status: "draft",
    scheduledFor: "",
    hashtags: [],
    imageId: "",
    imagePrompt: "",
    notes: "",
    slides: [],
    pollQuestion: "",
    pollOptions: [],
    imageText: "",
    seriesId: "",
    seriesIndex: 0,
    versions: [],
    createdAt: now,
    updatedAt: now,
    publishedAt: "",
    publishedUrl: "",
    ...patch,
  };
}

export function copyDraft(d: Draft, patch: Partial<Draft>): Draft {
  const published = d.status === "published";
  const now = new Date().toISOString();
  return newDraft({ ...d, id: newId("d"), versions: [], seriesId: "", seriesIndex: 0, status: published ? "draft" : d.status, scheduledFor: published ? "" : d.scheduledFor, publishedAt: "", publishedUrl: "", createdAt: now, updatedAt: now, ...patch });
}

export function withVersion(draft: Draft, text: string, source: string): Draft {
  if (text === draft.text) return draft;
  const versions = draft.text.trim() ? [...draft.versions, { at: new Date().toISOString(), text: draft.text, source }].slice(-MAX_VERSIONS) : draft.versions;
  return { ...draft, text, versions, updatedAt: new Date().toISOString() };
}

export function restoreDraftVersion(draft: Draft, index: number): Draft {
  const version = draft.versions[index];
  if (!version) return draft;
  const versions = draft.versions.filter((_, i) => i !== index);
  if (draft.text.trim() && draft.text !== version.text) versions.push({ at: new Date().toISOString(), text: draft.text, source: "restore" });
  return { ...draft, text: version.text, versions: versions.slice(-MAX_VERSIONS), updatedAt: new Date().toISOString() };
}

export function isBlankDraft(d: Draft): boolean {
  return ![d.title, d.text, d.notes, d.imageId, d.imagePrompt, d.imageText, d.pollQuestion].some((v) => v.trim())
    && d.versions.length === 0 && d.hashtags.length === 0 && d.slides.length === 0 && d.pollOptions.length === 0;
}

export function draftTitle(d: Pick<Draft, "title" | "text">): string {
  const title = d.title.trim() || d.text.trim().split("\n")[0]?.trim() || "";
  return title.length > 80 ? `${clip(title, 80)}…` : title || "بدون عنوان";
}

export function hasArabic(text: string): boolean {
  return /[؀-ۿ]/.test(text);
}

export function hashtagsOf(text: string): string[] {
  const tags = text.match(/#[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*/gu) ?? [];
  return [...new Set(tags.map((t) => t.replace(/\p{M}/gu, "").toLowerCase()))];
}

export function normalizeHashtag(value: string): string {
  const clean = value.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return clean ? `#${clean}` : "";
}

export function withHashtags(text: string, tags: string[]): string {
  const present = new Set(hashtagsOf(text));
  const missing = tags.map(normalizeHashtag).filter((t) => {
    if (!t || present.has(t.toLowerCase())) return false;
    present.add(t.toLowerCase());
    return true;
  });
  if (missing.length === 0) return text;
  return `${text.trimEnd()}\n\n${missing.join(" ")}`;
}

export function foldPreview(text: string): { visible: string; folded: boolean } {
  const lines = text.split("\n");
  let visible = lines.slice(0, 3).join("\n");
  if (visible.length > FOLD_AT) visible = clip(visible, FOLD_AT);
  return { visible: visible.trimEnd(), folded: visible.length < text.trimEnd().length };
}

export type CheckLevel = "good" | "warn" | "bad";

export interface PostCheck {
  level: CheckLevel;
  text: string;
}

const LINK = /https?:\/\/\S+/i;
const QUESTION = /[?؟]\s*$|[?؟]\s*\n/m;

export function postChecks(d: Pick<Draft, "text" | "hashtags" | "format" | "imageId" | "slides" | "pollQuestion" | "pollOptions">): PostCheck[] {
  const text = d.text.trim();
  if (!text) return [{ level: "bad", text: "المنشور فاضي." }];
  const out: PostCheck[] = [];
  const full = withHashtags(text, d.hashtags);
  const firstLine = text.split("\n")[0] ?? "";
  if (full.length > POST_LIMIT) out.push({ level: "bad", text: `أطول من حد LinkedIn بـ ${full.length - POST_LIMIT} حرف.` });
  else if (text.length < 150) out.push({ level: "warn", text: "قصير كثير. المنشورات اللي فيها فكرة واضحة وقيمة بتاخذ تفاعل أكثر." });
  else out.push({ level: "good", text: "الطول مناسب." });
  if (firstLine.length > FOLD_AT) out.push({ level: "warn", text: "أول سطر طويل. خلّي البداية جملة قصيرة وقوية قبل \"شوف المزيد\"." });
  else out.push({ level: "good", text: "البداية قصيرة وبتبين قبل \"شوف المزيد\"." });
  if (/[^\n]{400,}/.test(text)) out.push({ level: "warn", text: "في فقرة طويلة كثير. قسّمها لأسطر أقصر عشان تنقرأ عالموبايل." });
  const tags = hashtagsOf(full).length;
  if (tags === 0) out.push({ level: "warn", text: "ما في هاشتاغات. ضيف 3 لـ 5." });
  else if (tags > 5) out.push({ level: "warn", text: `في ${tags} هاشتاغ. 3 لـ 5 كفاية.` });
  else out.push({ level: "good", text: `${tags} هاشتاغ.` });
  if (LINK.test(text)) out.push({ level: "warn", text: "في رابط بالنص. LinkedIn بيقلل وصول المنشورات اللي فيها روابط، فكّر تحطه بأول تعليق." });
  if (!QUESTION.test(text.split("\n").slice(-3).join("\n"))) out.push({ level: "warn", text: "ما في سؤال أو دعوة للتفاعل بالآخر." });
  if (d.format === "image" && !d.imageId) out.push({ level: "warn", text: "النوع صورة بس ما في صورة لسا." });
  if (d.format === "carousel" && d.slides.length < 3) out.push({ level: "warn", text: "الكاروسيل بحاجة 3 شرائح على الأقل." });
  if (d.format === "poll" && (!d.pollQuestion.trim() || d.pollOptions.filter((o) => o.trim()).length < 2)) out.push({ level: "warn", text: "الاستطلاع بحاجة سؤال وخيارين على الأقل." });
  return out;
}

export function publishText(d: Pick<Draft, "text" | "hashtags">): string {
  return withHashtags(d.text.trim(), d.hashtags).trim();
}

const SHARE_BASE = "https://www.linkedin.com/feed/?shareActive=true";
const MAX_SHARE_URL = 6000;

export function shareUrl(text: string): string {
  const url = `${SHARE_BASE}&text=${encodeURIComponent(text)}`;
  return url.length <= MAX_SHARE_URL ? url : SHARE_BASE;
}

export function readingSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round((words / 220) * 60));
}

export interface ContentStats {
  total: number;
  last90: number;
  perWeek90: number;
  daysSinceLast: number | null;
  avgLength: number;
  arabicShare: number;
  mediaShare: number;
  byMonth: Array<{ month: string; count: number }>;
  byWeekday: number[];
  topHashtags: Array<[string, number]>;
  topPosts: Post[];
}

function engagement(m: PostMetrics | null): number {
  return m ? m.reactions + m.comments * 3 + m.reposts * 4 : -1;
}

export function contentStats(posts: Post[], now = new Date()): ContentStats {
  const sorted = [...posts].filter((p) => p.at).sort((a, b) => b.at.localeCompare(a.at));
  const day = 86_400_000;
  const since90 = now.getTime() - 90 * day;
  const last90 = sorted.filter((p) => Date.parse(p.at) >= since90).length;
  const months = new Map<string, number>();
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const tags = new Map<string, number>();
  let length = 0;
  let arabic = 0;
  let media = 0;
  for (const p of sorted) {
    const at = localDay(p.at);
    const date = new Date(`${at}T00:00:00Z`);
    months.set(at.slice(0, 7), (months.get(at.slice(0, 7)) ?? 0) + 1);
    if (!Number.isNaN(date.getTime())) weekdays[date.getUTCDay()]! += 1;
    for (const t of hashtagsOf(p.text)) tags.set(t, (tags.get(t) ?? 0) + 1);
    length += p.text.length;
    if (hasArabic(p.text)) arabic += 1;
    if (p.media) media += 1;
  }
  const n = sorted.length;
  const first = localDay(sorted[n - 1]?.at ?? "").slice(0, 7);
  const byMonth: Array<{ month: string; count: number }> = [];
  if (first) {
    const cursor = new Date(now.getFullYear(), now.getMonth(), 1);
    while (byMonth.length < 240) {
      const key = dayKey(cursor).slice(0, 7);
      byMonth.unshift({ month: key, count: months.get(key) ?? 0 });
      if (key <= first) break;
      cursor.setMonth(cursor.getMonth() - 1);
    }
  }
  const latest = sorted[0] ? Date.parse(sorted[0].at) : NaN;
  return {
    total: n,
    last90,
    perWeek90: Math.round((last90 / (90 / 7)) * 10) / 10,
    daysSinceLast: Number.isNaN(latest) ? null : Math.max(0, Math.floor((now.getTime() - latest) / day)),
    avgLength: n ? Math.round(length / n) : 0,
    arabicShare: n ? Math.round((arabic / n) * 100) : 0,
    mediaShare: n ? Math.round((media / n) * 100) : 0,
    byMonth,
    byWeekday: weekdays,
    topHashtags: [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15),
    topPosts: sorted.filter((p) => p.metrics).sort((a, b) => engagement(b.metrics) - engagement(a.metrics)).slice(0, 5),
  };
}

export function safeUrl(value: string): string {
  const v = value.trim();
  return /^https:\/\/[^\s]+$/i.test(v) ? v : "";
}

export function postKey(url: string): string {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    decoded = url;
  }
  const urn = /urn:li:(?:share|ugcPost|activity):\d+/.exec(decoded)?.[0];
  if (urn) return urn;
  const slug = /linkedin\.com\/posts\/[^/?#]*-(share|ugcPost|activity)-(\d{10,})(?:-|[/?#]|$)/i.exec(decoded);
  if (!slug) return "";
  return `urn:li:${slug[1]!.toLowerCase() === "ugcpost" ? "ugcPost" : slug[1]!.toLowerCase()}:${slug[2]}`;
}

function textKey(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 160).toLowerCase();
}

const POST_URN = /^urn:li:(share|ugcPost|activity):\d+$/;
const SAME_TEXT_MS = 45 * 86_400_000;

function postKeys(p: Post, extra: string[] = []): string[] {
  return [...new Set([p.id, ...extra, postKey(p.url)].filter(Boolean))];
}

function sameText(a: Post, aKeys: string[], b: Post, bKeys: string[]): boolean {
  const kinds = new Map(aKeys.filter((k) => POST_URN.test(k)).map((k) => [k.slice(0, k.lastIndexOf(":")), k]));
  for (const key of bKeys) {
    const other = POST_URN.test(key) ? kinds.get(key.slice(0, key.lastIndexOf(":"))) : undefined;
    if (other && other !== key) return false;
  }
  if (a.id.startsWith("m_") || b.id.startsWith("m_")) return true;
  const gap = Math.abs(Date.parse(a.at) - Date.parse(b.at));
  return Number.isNaN(gap) || gap <= SAME_TEXT_MS;
}

class PostIndex {
  private readonly byKey = new Map<string, number>();
  private readonly byText = new Map<string, number[]>();
  private readonly keys: string[][] = [];

  constructor(private readonly posts: Post[]) {
    posts.forEach((_, i) => this.add(i));
  }

  add(i: number, extra: string[] = []): void {
    const p = this.posts[i]!;
    const text = textKey(p.text);
    if (text && !this.keys[i]) this.byText.set(text, [...(this.byText.get(text) ?? []), i]);
    this.keys[i] = postKeys(p, [...(this.keys[i] ?? []), ...extra]);
    for (const key of this.keys[i]) if (!this.byKey.has(key)) this.byKey.set(key, i);
  }

  find(p: Post, extra: string[] = []): number | undefined {
    const keys = postKeys(p, extra);
    for (const key of keys) {
      const i = this.byKey.get(key);
      if (i !== undefined) return i;
    }
    const gap = (i: number): number => Math.abs(Date.parse(this.posts[i]!.at) - Date.parse(p.at)) || 0;
    return (this.byText.get(textKey(p.text)) ?? []).filter((i) => sameText(this.posts[i]!, this.keys[i]!, p, keys)).sort((a, b) => gap(a) - gap(b))[0];
  }
}

export function mergeExportPosts(current: Post[], imported: Post[]): Post[] {
  const incoming = new PostIndex(imported);
  const kept = current.filter((p) => p.origin !== "export" && incoming.find(p) === undefined);
  const measured = current.filter((p) => p.metrics);
  const metrics = new PostIndex(measured);
  const known = (p: Post): PostMetrics | null => {
    const i = metrics.find(p);
    return i === undefined ? null : measured[i]!.metrics;
  };
  return [...kept, ...imported.map((p) => ({ ...p, metrics: p.metrics ?? known(p) }))].sort((a, b) => b.at.localeCompare(a.at));
}

export interface SyncedPost {
  post: Post;
  keys: string[];
}

export interface SyncMerge {
  posts: Post[];
  added: number;
  updated: number;
}

function sameMetrics(a: PostMetrics | null, b: PostMetrics | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function syncedMetrics(old: PostMetrics | null, next: PostMetrics | null): PostMetrics | null {
  if (!old || !next) return next ?? old;
  const counted = next.reactions + next.comments + next.reposts > 0;
  return { ...(counted ? next : old), impressions: Math.max(next.impressions, old.impressions) };
}

export function postsSince(syncedAt: string, now = new Date(), recentDays = 90): string {
  const last = Date.parse(syncedAt);
  if (Number.isNaN(last)) return "";
  const day = 86_400_000;
  return new Date(Math.min(now.getTime() - recentDays * day, last - day)).toISOString().slice(0, 10);
}

function manualPostId(draftId: string): string {
  return `m-${draftId}`;
}

export function draftPosts(content: Pick<ContentState, "drafts" | "posts">): Set<Post> {
  const index = new PostIndex(content.posts);
  const found = new Set<Post>();
  for (const d of content.drafts) {
    if (d.status !== "published" || !d.publishedAt) continue;
    const i = index.find(publishedPost(d, d.publishedAt, d.publishedUrl));
    if (i !== undefined) found.add(content.posts[i]!);
  }
  return found;
}

function publishedPost(d: Draft, at: string, url: string): Post {
  return { id: manualPostId(d.id), at, text: publishText(d), url, sharedUrl: "", media: d.imageId || d.slides.length ? "local" : "", origin: "manual", metrics: null };
}

export function setDraftStatus(content: ContentState, id: string, status: DraftStatus, at: string, link = ""): void {
  const d = content.drafts.find((x) => x.id === id);
  if (!d || d.status === status) return;
  const change = (patch: Partial<Draft>): void => {
    content.drafts = content.drafts.map((x) => (x.id === id ? { ...x, ...patch, status, updatedAt: at } : x));
  };
  if (status === "published") {
    const post = publishedPost(d, at, link);
    const others = content.posts.filter((p) => p.id !== post.id);
    if (post.text && new PostIndex(others).find(post) === undefined) others.unshift(post);
    content.posts = others;
    change({ publishedAt: at, publishedUrl: link });
  } else if (d.status === "published") {
    content.posts = content.posts.filter((p) => p.id !== manualPostId(id));
    change({ publishedAt: "", publishedUrl: "" });
  } else change({});
}

export function dateChange(d: Draft, date: string): Pick<Draft, "scheduledFor" | "status"> {
  if (!date) return { scheduledFor: "", status: d.status === "scheduled" ? "ready" : d.status };
  return { scheduledFor: date, status: (d.status === "ready" || d.status === "draft") && d.text.trim() ? "scheduled" : d.status };
}

export function mergeSyncedPosts(current: Post[], synced: SyncedPost[]): SyncMerge {
  const posts = [...current];
  const index = new PostIndex(posts);
  let added = 0;
  let updated = 0;
  for (const { post, keys } of synced) {
    const match = index.find(post, keys);
    if (match === undefined) {
      posts.push(post);
      index.add(posts.length - 1, keys);
      added += 1;
      continue;
    }
    const old = posts[match]!;
    const next: Post = { ...old, text: (old.origin === "sync" && post.text) || old.text || post.text, url: old.url || post.url, at: old.at || post.at, media: old.media || post.media, metrics: syncedMetrics(old.metrics, post.metrics) };
    if (!sameMetrics(old.metrics, next.metrics) || next.text !== old.text || next.url !== old.url) updated += 1;
    posts[match] = next;
    index.add(match, keys);
  }
  return { posts: posts.sort((a, b) => b.at.localeCompare(a.at)), added, updated };
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => (options.includes(value as T) ? (value as T) : fallback);
const LANGS: ContentLang[] = ["ar", "en"];

function metrics(v: unknown): PostMetrics | null {
  const r = asRecord(v);
  if (!("impressions" in r) && !("reactions" in r) && !("comments" in r) && !("reposts" in r)) return null;
  const n = (k: string): number => Math.max(0, Math.round(asNumber(r[k], 0)));
  return { impressions: n("impressions"), reactions: n("reactions"), comments: n("comments"), reposts: n("reposts") };
}

export function sanitizePost(v: unknown): Post | null {
  const r = asRecord(v);
  const id = asString(r.id, 300);
  const text = asString(r.text, 6000);
  if (!id || (!text && !asString(r.url))) return null;
  return {
    id,
    at: asString(r.at, 40),
    text,
    url: safeUrl(asString(r.url, 500)),
    sharedUrl: safeUrl(asString(r.sharedUrl, 1000)),
    media: asString(r.media, 1000),
    origin: r.origin === "manual" || r.origin === "sync" ? r.origin : "export",
    metrics: metrics(r.metrics),
  };
}

function sanitizeDraft(v: unknown): Draft | null {
  const r = asRecord(v);
  const id = asString(r.id, 60);
  if (!id) return null;
  return newDraft({
    id,
    title: asString(r.title, 300),
    text: asString(r.text, MAX_DRAFT_CHARS),
    lang: oneOf(r.lang, LANGS, "ar"),
    format: oneOf(r.format, POST_FORMATS, "text"),
    pillar: asString(r.pillar, 120),
    status: oneOf(r.status, DRAFT_STATUSES, "draft"),
    scheduledFor: asString(r.scheduledFor, 20),
    hashtags: asStringList(r.hashtags, 30).map(normalizeHashtag).filter(Boolean),
    imageId: asString(r.imageId, 60),
    imagePrompt: asString(r.imagePrompt, 10_000),
    notes: asString(r.notes, 20_000),
    slides: list(r.slides).slice(0, 20).map((s) => {
      const x = asRecord(s);
      return { title: asString(x.title, 200), body: asString(x.body, 1000) };
    }),
    pollQuestion: asString(r.pollQuestion, 140),
    pollOptions: asStringList(r.pollOptions, 4).map((o) => o.slice(0, 30)),
    imageText: asString(r.imageText, 120),
    seriesId: asString(r.seriesId, 60),
    seriesIndex: Math.min(30, Math.max(0, Math.round(asNumber(r.seriesIndex, 0)))),
    versions: list(r.versions).slice(-MAX_VERSIONS).map((x) => {
      const ver = asRecord(x);
      return { at: asString(ver.at, 40), text: asString(ver.text, MAX_DRAFT_CHARS), source: asString(ver.source, 80) };
    }).filter((ver) => ver.text),
    createdAt: asString(r.createdAt, 40),
    updatedAt: asString(r.updatedAt, 40),
    publishedAt: asString(r.publishedAt, 40),
    publishedUrl: safeUrl(asString(r.publishedUrl, 500)),
  });
}

export function sanitizeIdea(v: unknown): ContentIdea | null {
  const r = asRecord(v);
  const title = asString(r.title, 200).trim();
  if (!title) return null;
  return {
    title,
    hook: asString(r.hook, 400).trim(),
    pillar: asString(r.pillar, 120).trim(),
    format: oneOf(r.format, POST_FORMATS, "text"),
    lang: oneOf(r.lang, LANGS, "ar"),
    why: asString(r.why, 400).trim(),
  };
}

export function sanitizeSeriesPart(v: unknown): SeriesPart | null {
  const r = asRecord(v);
  const title = asString(r.title, 200).trim();
  if (!title) return null;
  return { title, hook: asString(r.hook, 400).trim(), angle: asString(r.angle, 600).trim(), format: oneOf(r.format, POST_FORMATS, "text"), why: asString(r.why, 400).trim() };
}

export function sanitizeSeries(v: unknown): ContentSeries | null {
  const r = asRecord(v);
  const id = asString(r.id, 60);
  const name = asString(r.name, 200).trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    theme: asString(r.theme, 800).trim(),
    arc: asString(r.arc, 1200).trim(),
    audience: asString(r.audience, 400).trim(),
    goal: asString(r.goal, 400).trim(),
    lang: oneOf(r.lang, LANGS, "ar"),
    pillar: asString(r.pillar, 120).trim(),
    parts: list(r.parts).slice(0, MAX_SERIES_PARTS).map(sanitizeSeriesPart).filter((p): p is SeriesPart => p !== null),
    createdAt: asString(r.createdAt, 40),
  };
}

export function sanitizeStrategy(v: unknown): ContentStrategy | null {
  const r = asRecord(v);
  if (!r.generatedAt) return null;
  return {
    model: asString(r.model, 100),
    generatedAt: asString(r.generatedAt, 40),
    postsAnalyzed: Math.max(0, asNumber(r.postsAnalyzed, 0)),
    summary: asString(r.summary, 1500),
    voice: asString(r.voice, 800),
    audience: asString(r.audience, 800),
    pillars: list(r.pillars).slice(0, 8).map((x) => {
      const p = asRecord(x);
      return { name: asString(p.name, 120).trim(), description: asString(p.description, 400), share: Math.min(100, Math.max(0, Math.round(asNumber(p.share, 0)))) };
    }).filter((p) => p.name),
    works: asStringList(r.works, 10),
    improve: asStringList(r.improve, 10),
    cadence: asString(r.cadence, 400),
    bestDays: asStringList(r.bestDays, 7),
    ideas: list(r.ideas).slice(0, 30).map(sanitizeIdea).filter((i): i is ContentIdea => i !== null),
  };
}

function sanitizeImageMeta(v: unknown): ImageMeta | null {
  const r = asRecord(v);
  const id = asString(r.id, 60);
  if (!id) return null;
  return {
    id,
    draftId: asString(r.draftId, 60),
    prompt: asString(r.prompt, 2000),
    model: asString(r.model, 60),
    createdAt: asString(r.createdAt, 40),
    width: Math.max(0, asNumber(r.width, 0)),
    height: Math.max(0, asNumber(r.height, 0)),
    source: r.source === "upload" ? "upload" : "ai",
  };
}

export function sanitizeContent(v: unknown): ContentState {
  const r = asRecord(v);
  const base = emptyContent();
  const s = asRecord(r.settings);
  const images: Record<string, ImageMeta> = {};
  for (const x of Object.values(asRecord(r.images))) {
    const meta = sanitizeImageMeta(x);
    if (meta) images[meta.id] = meta;
  }
  return {
    posts: list(r.posts).map(sanitizePost).filter((p): p is Post => p !== null),
    drafts: list(r.drafts).map(sanitizeDraft).filter((d): d is Draft => d !== null),
    strategy: sanitizeStrategy(r.strategy),
    images,
    series: list(r.series).slice(0, 100).map(sanitizeSeries).filter((x): x is ContentSeries => x !== null),
    postsSyncedAt: asString(r.postsSyncedAt, 40),
    settings: {
      postsPerWeek: Math.min(14, Math.max(1, Math.round(asNumber(s.postsPerWeek, base.settings.postsPerWeek)))),
      defaultLang: oneOf(s.defaultLang, LANGS, "ar"),
      pillars: asStringList(s.pillars, 12),
      hashtags: asStringList(s.hashtags, 20).map(normalizeHashtag).filter(Boolean),
      imageModel: imageModelId(s.imageModel),
      imageQuality: oneOf(s.imageQuality, IMAGE_QUALITIES, base.settings.imageQuality),
      imageStyle: asString(s.imageStyle, 40) || base.settings.imageStyle,
      imageAspect: oneOf(s.imageAspect, IMAGE_ASPECTS, base.settings.imageAspect),
      imageCount: Math.min(MAX_IMAGE_COUNT, Math.max(1, Math.round(asNumber(s.imageCount, base.settings.imageCount)))),
      brandColors: asString(s.brandColors, 200).trim(),
    },
  };
}
