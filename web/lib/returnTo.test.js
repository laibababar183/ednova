import { beforeEach, describe, expect, it } from "vitest";
import { rememberReturnTo, takeReturnTo } from "./returnTo";

beforeEach(() => window.sessionStorage.clear());

describe("returnTo (M-07 sign-in handoff)", () => {
  it("returns the remembered extension page once", () => {
    rememberReturnTo("/extension/connect");
    expect(takeReturnTo()).toBe("/extension/connect");
    expect(takeReturnTo()).toBe("/dashboard");
  });

  it("ignores paths that are not allowlisted (no open redirect)", () => {
    for (const path of [
      "https://evil.example.com",
      "//evil.example.com",
      "/settings",
      "/extension/connect?next=https://evil.example.com",
      "/extension/connect/../settings",
    ]) {
      rememberReturnTo(path);
      expect(takeReturnTo("/dashboard")).toBe("/dashboard");
    }
    window.sessionStorage.setItem(
      "ednova_return_to",
      "https://evil.example.com",
    );
    expect(takeReturnTo()).toBe("/dashboard");
  });
});
