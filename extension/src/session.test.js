import { beforeEach, describe, expect, it } from "vitest";
import { installFakeChrome } from "./test-utils/fakeChrome";
import { SESSION_KEY, clearSession, getSession, saveSession } from "./session";

const AUTH = {
  access_token: "ednova-jwt",
  token_type: "bearer",
  expires_in: 3600,
  user: { id: "u1", name: "Ali", email: "student1@example.com", extra: "x" },
};

let chrome;
beforeEach(() => {
  chrome = installFakeChrome();
});

describe("session storage (TBD-09, BR-01, BRT-01, FT-12)", () => {
  it("stores only the EDNOVA token, expiry and safe user info", async () => {
    await saveSession(AUTH, 1000);
    expect(chrome.data[SESSION_KEY]).toEqual({
      token: "ednova-jwt",
      expiresAt: 1000 + 3600 * 1000,
      user: { id: "u1", name: "Ali", email: "student1@example.com" },
    });
    expect(Object.keys(chrome.data)).toEqual([SESSION_KEY]);
    expect(JSON.stringify(chrome.data).toLowerCase()).not.toContain("google");
  });

  it("returns the session until shortly before it expires, then clears it", async () => {
    await saveSession(AUTH, 0);
    expect((await getSession(60 * 1000)).token).toBe("ednova-jwt");
    expect(await getSession(3600 * 1000 - 10 * 1000)).toBeNull();
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
  });

  it("returns null when signed out", async () => {
    expect(await getSession()).toBeNull();
    await saveSession(AUTH);
    await clearSession();
    expect(await getSession()).toBeNull();
  });
});
