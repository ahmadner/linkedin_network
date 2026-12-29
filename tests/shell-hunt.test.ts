import { describe, expect, it } from "vitest";
import { lastDataAt } from "../src/ui/context";
import { localStamp } from "../src/core/dates";
import { arabicError } from "../src/ui/errors";
import { addedLastYear } from "../src/ui/views/dashboard";
import type { Contact } from "../src/core/types";
import { emptyDataset } from "../src/core/dataset";

function withDates(lastSyncAt: string, exportImportedAt: string): Parameters<typeof lastDataAt>[0] {
  const { sync, importMeta } = emptyDataset();
  return { sync: { ...sync, lastSyncAt }, importMeta: { ...importMeta, exportImportedAt } };
}

describe("app shell", () => {
  it("shows times in the local time zone", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Amman";
    try {
      expect(localStamp("2026-12-28T22:15:00.000Z")).toBe("2026-12-29 01:15");
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
    expect(localStamp("")).toBe("");
  });

  it("uses the newer of the last sync and the last export", () => {
    expect(lastDataAt(withDates("2026-01-01T00:00:00Z", "2026-05-01T00:00:00Z"))).toBe("2026-05-01T00:00:00Z");
    expect(lastDataAt(withDates("2026-06-01T00:00:00Z", "2026-05-01T00:00:00Z"))).toBe("2026-06-01T00:00:00Z");
    expect(lastDataAt(withDates("", ""))).toBe("");
  });

  it("explains storage and broken file errors in Arabic", () => {
    for (const text of ["Internal error opening backing store for indexedDB.open.", "IndexedDB is not available", "invalid zip data", "Background task crashed", "LinkedIn did not accept the messages request"]) {
      expect(arabicError(text)).toMatch(/[\u0600-\u06ff]/);
    }
  });

  it("counts the last 12 months from today, not from the newest contact", () => {
    const contacts = ["2023-01-10", "2023-02-10", "2026-03-01"].map((connectedDate) => ({ connectedDate, bucket: "C" }) as Contact);
    expect(addedLastYear(contacts, "2026-12-29")).toBe(1);
    expect(addedLastYear(contacts.slice(0, 2), "2026-12-29")).toBe(0);
  });
});
