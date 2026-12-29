import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyDataset } from "../src/core/dataset";
import { localDay, localTime } from "../src/core/dates";
import { awaitingMe } from "../src/core/history";
import { analyze, contactKey, newTracking } from "../src/core/pipeline";
import { sanitizeProfile } from "../src/core/profile";
import { splitTags, tagCounts } from "../src/core/tags";
import { sentDate } from "../src/core/tracking";
import type { Contact, RawConnection, StoredMessage, Tracking } from "../src/core/types";
import { sampleProfile } from "./helpers";

const ME = { name: "Ahmad Nueirat", slug: "ahmad-nueirat" };
const SALMA = { name: "Salma Odeh", slug: "salma-odeh" };

function connection(fields: Partial<RawConnection>): RawConnection {
  return {
    firstName: "Salma", lastName: "Odeh", profileUrl: "https://www.linkedin.com/in/salma-odeh", email: "", company: "Acme",
    position: "Engineer", connectedOn: "2024-03-14", origin: "linkedin", sourceRow: 0, issues: [], ...fields,
  };
}

function message(at: string, outgoing: boolean): StoredMessage {
  return { id: `${at}|${outgoing}`, conversationId: "2-salma", at, outgoing, from: outgoing ? ME : SALMA, to: [outgoing ? SALMA : ME], content: "hello", origin: "linkedin" };
}

function contacts(connections: RawConnection[], options: { messages?: StoredMessage[]; tracking?: Record<string, Tracking>; targeting?: Record<string, string[]> } = {}): Contact[] {
  const profile = sanitizeProfile(sampleProfile());
  Object.assign(profile.targeting, options.targeting);
  return analyze({
    dataset: { ...emptyDataset(), owner: { ...ME, identityMethod: "LinkedIn sync" }, connections, messages: options.messages ?? [] },
    profile, overrides: {}, tracking: options.tracking ?? {}, log: [], aiMessages: {}, aiClassifications: {}, today: "2026-11-27",
  }).contacts;
}

const sent = (patch: Partial<Tracking> = {}): Tracking => ({ ...newTracking(), status: "Message sent", dateSent: "2026-11-27", ...patch });

describe("tracking a contact by hand", () => {
  it("stays with that contact when another one has the same name", () => {
    const first = connection({ profileUrl: "" });
    const second = connection({ profileUrl: "", company: "Globex" });
    const linked = connection({});
    const list = contacts([first, second, linked], { tracking: { [contactKey(first)]: sent() } });
    expect(list.filter((c) => c.contactedBefore).map((c) => c.companyClean)).toEqual(["Acme"]);
    expect(list.filter((c) => c.contactedBefore).map((c) => c.slug)).toEqual([""]);
  });

  it("does not count a tracked send again once its message is synced", () => {
    const [salma] = contacts([connection({})], { messages: [message("2026-11-27T08:00:00Z", true), message("2026-11-27T09:00:00Z", false)], tracking: { "slug:salma-odeh": sent({ status: "Replied" }) } });
    expect(salma!.history).toMatchObject({ sentByMe: 1, received: 1 });
  });

  it("keeps a reply that came on the day of the tracked send waiting for me", () => {
    const [salma] = contacts([connection({})], { messages: [message("2026-11-27T09:00:00Z", false)], tracking: { "slug:salma-odeh": sent() } });
    expect(awaitingMe(salma!)).toBe(true);
  });
});

describe("tag counts", () => {
  it("count one tag written in different letter cases once per contact", () => {
    const [a] = contacts([connection({})], { tracking: { "slug:salma-odeh": { ...newTracking(), tags: ["HR"] } } });
    const [b] = contacts([connection({})], { tracking: { "slug:salma-odeh": { ...newTracking(), tags: ["hr"] } } });
    expect(tagCounts([a!, b!, a!])).toEqual([["HR", 3]]);
  });
});

describe("target and excluded companies", () => {
  const twoJobs = connection({ company: "Acme", companies: ["Acme", "Globex"] });

  it("count every current company of the person", () => {
    expect(contacts([twoJobs], { targeting: { target_companies: ["Globex"], excluded_companies: [] } })[0]!.scoreBreakdown).toContain("target company");
    expect(contacts([twoJobs], { targeting: { target_companies: [], excluded_companies: ["Globex"] } })[0]!.bucket).toBe("X");
  });
});

describe("the send date", () => {
  it("is set by a send, moved by a follow-up and left alone by other statuses", () => {
    const today = "2026-11-27";
    expect(sentDate(newTracking(), "Message sent", today)).toBe(today);
    expect(sentDate(newTracking(), "Replied", today)).toBe("");
    expect(sentDate(newTracking(), "Closed - no fit", today)).toBe("");
    expect(sentDate(sent({ dateSent: "2026-11-01" }), "Follow-up sent", today)).toBe(today);
    expect(sentDate(sent({ dateSent: "2026-11-01" }), "Replied", today)).toBe("2026-11-01");
  });
});

describe("message times", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("are shown on the local day and hour, and plain dates stay as they are", () => {
    vi.stubEnv("TZ", "Asia/Amman");
    expect([localDay("2026-11-26T22:30:00Z"), localTime("2026-11-26T22:30:00Z")]).toEqual(["2026-11-27", "01:30"]);
    expect([localDay("2026-11-26"), localTime("2026-11-26")]).toEqual(["2026-11-26", ""]);
    expect([localDay(""), localTime("")]).toEqual(["", ""]);
  });
});

describe("typed tags", () => {
  it("are split on Latin and Arabic commas", () => {
    expect(splitTags("عمان، HR, hr ,تقنية")).toEqual(["عمان", "HR", "تقنية"]);
  });
});
