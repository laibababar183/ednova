import { describe, expect, it } from "vitest";
import { initialOf } from "./initial";

describe("initialOf (avatar aur course tile)", () => {
  it("gives the first letter in upper case", () => {
    expect(initialOf("  mahnoor")).toBe("M");
  });

  it("gives ? when there is no name", () => {
    expect(initialOf("")).toBe("?");
    expect(initialOf(null)).toBe("?");
  });
});
