import { describe, expect, it } from "vitest";
import { parseDate } from "../src/core/dates";
import { memoize } from "../src/core/memo";
import { messageWriter, type MessageContext } from "../src/core/messages";
import { defaultProfile } from "../src/core/profile";

const context: MessageContext = { greetingName: "Sara", theirRole: "CTO", company: "Zain", industry: "Telecom", function: "Product", archetype: "senior_leader", mode: "cold", daysSince: null };

describe("remembered results", () => {
  it("computes each value once, also when the result is null", () => {
    let calls = 0;
    const read = memoize((value: string) => {
      calls += 1;
      return value === "" ? null : value.length;
    });
    expect([read("abc"), read("abc"), read(""), read("")]).toEqual([3, 3, null, null]);
    expect(calls).toBe(2);
  });

  it("stays correct after it drops old values at the limit", () => {
    const read = memoize((value: string) => value.toUpperCase(), 2);
    expect(["a", "b", "c", "a", "b"].map(read)).toEqual(["A", "B", "C", "A", "B"]);
  });

  it("writes new messages after the profile is edited in place", () => {
    const profile = defaultProfile();
    profile.me.current_role = "Backend Engineer";
    expect(messageWriter(profile)(context).message_en).toContain("Backend Engineer");
    profile.me.current_role = "Data Analyst";
    const after = messageWriter(profile)(context).message_en;
    expect(after).toContain("Data Analyst");
    expect(after).not.toContain("Backend Engineer");
  });
});

describe("calendar checks", () => {
  it("accepts real days only", () => {
    expect(["2024-02-29", "2000-02-29", "2025-04-30"].map((d) => parseDate(d))).toEqual(["2024-02-29", "2000-02-29", "2025-04-30"]);
    expect(["2023-02-29", "1900-02-29", "2025-04-31", "2025-13-01", "2025-01-00"].map((d) => parseDate(d))).toEqual([null, null, null, null, null]);
  });
});
