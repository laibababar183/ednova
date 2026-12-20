import { describe, expect, it } from "vitest";
import { SYNC_LABELS, formatRelative, materialLabel } from "./format";

const NOW = new Date("2026-12-21T12:00:00Z").getTime();

describe("formatRelative", () => {
  it.each([
    ["2026-12-21T11:59:40Z", "just now"],
    ["2026-12-21T11:55:00Z", "5 min ago"],
    ["2026-12-21T09:00:00Z", "3 h ago"],
    ["2026-12-20T11:00:00Z", "1 day ago"],
    ["2026-12-18T12:00:00Z", "3 days ago"],
  ])("%s -> %s", (value, text) => {
    expect(formatRelative(value, NOW)).toBe(text);
  });

  it("shows a date for older times and nothing for bad input", () => {
    expect(formatRelative("2026-11-01T12:00:00Z", NOW)).toBe(
      new Date("2026-11-01T12:00:00Z").toLocaleDateString(),
    );
    expect(formatRelative("not a date", NOW)).toBe("");
  });
});

describe("labels", () => {
  it("covers all sync states (Figure 4.6) and pluralises materials", () => {
    expect(Object.keys(SYNC_LABELS)).toEqual([
      "pending",
      "syncing",
      "success",
      "failed",
    ]);
    expect(materialLabel(1)).toBe("1 indexed material");
    expect(materialLabel(0)).toBe("0 indexed materials");
  });
});
