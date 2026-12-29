import { localDay, localStamp } from "../src/core/dates";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  contentStats, copyDraft, dateChange, draftPosts, draftTitle, emptyContent, foldPreview, mergeExportPosts, mergeSyncedPosts, newDraft, postKey, postsSince, publishText, sanitizeContent, setDraftStatus, withHashtags, type Post,
} from "../src/core/content";
import { searchMatcher } from "../src/core/search";

const SHARE = "urn:li:share:7260000000000000001";
const SHARE_2 = "urn:li:share:7360000000000000002";
const ACTIVITY = "urn:li:activity:7260000000000000003";
const url = (urn: string): string => `https://www.linkedin.com/feed/update/${urn}/`;
const metrics = { impressions: 100, reactions: 40, comments: 3, reposts: 1 };
const AT = "2026-11-20T10:00:00.000Z";

function post(patch: Partial<Post>): Post {
  return { id: "p1", at: "2026-11-01T10:00:00Z", text: "hello", url: "", sharedUrl: "", media: "", origin: "export", metrics: null, ...patch };
}

describe("local days", () => {
  const zone = process.env.TZ;
  beforeEach(() => {
    process.env.TZ = "Asia/Amman";
  });
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it("shows the day and time of the user, not UTC", () => {
    expect(localDay("2026-11-30T22:30:00.000Z")).toBe("2026-12-01");
    expect(localStamp("2026-11-30T22:30:00.000Z")).toBe("2026-12-01 01:30");
    expect(localDay("2026-11-30")).toBe("2026-11-30");
    expect(localDay("")).toBe("");
  });

  it("counts posts in the user's month and weekday", () => {
    const stats = contentStats([post({ at: "2026-11-30T22:30:00.000Z" })], new Date("2026-12-02T10:00:00Z"));
    expect(stats.byMonth).toEqual([{ month: "2026-12", count: 1 }]);
    expect(stats.byWeekday).toEqual([0, 0, 1, 0, 0, 0, 0]);
  });
});

describe("post stats", () => {
  it("keeps the recent months when one post has a very old date", () => {
    const stats = contentStats([post({ id: "a", at: "0202-01-01T12:00:00Z" }), post({ id: "b", at: "2026-11-05T12:00:00Z" })], new Date("2026-11-20T12:00:00Z"));
    expect(stats.byMonth.at(-1)).toEqual({ month: "2026-11", count: 1 });
  });
});

describe("post merge", () => {
  const eid = "كل عام وأنتم بخير";

  it("keeps two posts that repeat the same text", () => {
    const old = post({ id: SHARE, at: "2025-03-30T08:00:00Z", text: eid, url: url(SHARE), origin: "sync", metrics });
    const fresh = post({ id: SHARE_2, at: "2026-03-20T08:00:00Z", text: eid, url: url(SHARE_2), origin: "sync", metrics: { ...metrics, reactions: 5 } });
    const merged = mergeSyncedPosts([old], [{ post: fresh, keys: [SHARE_2] }]);
    expect(merged.added).toBe(1);
    expect(merged.posts.map((p) => [p.id, p.metrics?.reactions])).toEqual([[SHARE_2, 5], [SHARE, 40]]);
    expect(mergeSyncedPosts([], [{ post: fresh, keys: [SHARE_2] }, { post: old, keys: [SHARE] }]).posts).toHaveLength(2);
  });

  it("does not drop a newer synced post or copy its counts when an older export has the same text", () => {
    const fresh = post({ id: SHARE_2, at: "2026-03-20T08:00:00Z", text: eid, origin: "sync", metrics });
    const merged = mergeExportPosts([fresh], [post({ id: SHARE, at: "2025-03-30T08:00:00Z", text: eid })]);
    expect(merged.map((p) => [p.id, p.metrics])).toEqual([[SHARE_2, metrics], [SHARE, null]]);
  });

  it("keeps typed counts when LinkedIn sends none", () => {
    const zero = { impressions: 0, reactions: 0, comments: 0, reposts: 0 };
    const merged = mergeSyncedPosts([post({ id: SHARE, metrics })], [{ post: post({ id: SHARE, origin: "sync", metrics: zero }), keys: [] }]);
    expect(merged.posts[0]?.metrics).toEqual(metrics);
    expect(merged.updated).toBe(0);
  });

  it("takes the edited text of a synced post", () => {
    const merged = mergeSyncedPosts([post({ id: SHARE, origin: "sync", text: "typo" })], [{ post: post({ id: SHARE, origin: "sync", text: "fixed" }), keys: [] }]);
    expect(merged.posts.map((p) => p.text)).toEqual(["fixed"]);
  });

  it("matches a manual post by the link LinkedIn copies", () => {
    const link = "https://www.linkedin.com/posts/ahmad-n_backend-java-activity-7260000000000000003-AbCd?utm_source=share";
    expect(postKey(link)).toBe(ACTIVITY);
    const merged = mergeSyncedPosts([post({ id: "m-d_1", origin: "manual", url: link, text: "before edit" })], [{ post: post({ id: SHARE, origin: "sync", text: "after edit" }), keys: [ACTIVITY, SHARE] }]);
    expect(merged.posts.map((p) => p.id)).toEqual(["m-d_1"]);
  });

  it("reads back far enough to cover the time since the last sync", () => {
    const now = new Date("2026-12-29T00:00:00Z");
    expect(postsSince("2026-12-20T00:00:00Z", now)).toBe("2026-09-30");
    expect(postsSince("2026-05-10T00:00:00Z", now)).toBe("2026-05-09");
    expect(postsSince("", now)).toBe("");
  });
});

describe("draft status", () => {
  it("adds and removes the post when the status changes", () => {
    const c = emptyContent();
    c.drafts = [newDraft({ id: "d_1", text: "Hi", hashtags: ["#A"], status: "ready" })];
    setDraftStatus(c, "d_1", "published", AT, url(SHARE));
    expect(c.drafts[0]).toMatchObject({ status: "published", publishedAt: AT, publishedUrl: url(SHARE) });
    expect(c.posts).toMatchObject([{ id: "m-d_1", text: "Hi\n\n#A", at: AT, origin: "manual" }]);
    expect(draftPosts(c)).toEqual(new Set(c.posts));
    setDraftStatus(c, "d_1", "draft", AT);
    expect(c.drafts[0]).toMatchObject({ status: "draft", publishedAt: "", publishedUrl: "" });
    expect(c.posts).toEqual([]);
  });

  it("does not add a second copy of a post that was already synced", () => {
    const c = emptyContent();
    c.drafts = [newDraft({ id: "d_1", text: "Hi", status: "ready" })];
    c.posts = [post({ id: SHARE, at: "2026-11-20T09:00:00Z", text: "Hi", origin: "sync", metrics })];
    setDraftStatus(c, "d_1", "published", AT);
    expect(c.posts.map((p) => p.id)).toEqual([SHARE]);
    expect([...draftPosts(c)].map((p) => p.id)).toEqual([SHARE]);
  });

  it("does not leave a draft scheduled without a date", () => {
    expect(dateChange(newDraft({ text: "x", status: "ready" }), "2026-12-01")).toEqual({ scheduledFor: "2026-12-01", status: "scheduled" });
    expect(dateChange(newDraft({ text: "x", status: "scheduled", scheduledFor: "2026-12-01" }), "")).toEqual({ scheduledFor: "", status: "ready" });
  });

  it("copies a published series part as a free draft that is not overdue", () => {
    const copy = copyDraft(newDraft({ id: "d_1", text: "x", status: "published", scheduledFor: "2020-01-01", publishedAt: AT, seriesId: "s_1", seriesIndex: 2 }), { title: "copy" });
    expect(copy).toMatchObject({ title: "copy", text: "x", status: "draft", scheduledFor: "", publishedAt: "", seriesId: "", seriesIndex: 0 });
    expect(copy.id).not.toBe("d_1");
  });
});

describe("post text", () => {
  it("keeps a long article after a reload", () => {
    const text = "نص طويل ".repeat(2000);
    const c = sanitizeContent({ drafts: [{ id: "d", text, versions: [{ text }] }] });
    expect(c.drafts[0]?.text).toBe(text);
    expect(c.drafts[0]?.versions[0]?.text).toBe(text);
  });

  it("does not repeat hashtags that differ by case or diacritics", () => {
    expect(withHashtags("x", ["#Java", "#java"])).toBe("x\n\n#Java");
    expect(withHashtags("عن #مُحتوى", ["#محتوى"])).toBe("عن #مُحتوى");
    expect(publishText({ text: "", hashtags: ["#A"] })).toBe("#A");
  });

  it("never cuts an emoji in half", () => {
    const text = `${"a".repeat(209)}😀 more`;
    expect(foldPreview(text).visible).toBe("a".repeat(209));
    expect(draftTitle({ title: `${"a".repeat(79)}😀b`, text: "" })).toBe(`${"a".repeat(79)}…`);
  });

  it("searches Arabic without hamza and diacritics but keeps hashtags", () => {
    expect(searchMatcher("اول تجربه مع #java")("أوّل تجربة\nمع #Java")).toBe(true);
  });
});
