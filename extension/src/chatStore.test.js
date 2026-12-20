import { beforeEach, describe, expect, it } from "vitest";
import { CHATS_KEY, getChatSessionId, setChatSessionId } from "./chatStore";
import { clearSession, saveSession } from "./session";
import { installFakeChrome } from "./test-utils/fakeChrome";

let chrome;
beforeEach(() => {
  chrome = installFakeChrome();
});

describe("chatStore (FR-007 follow-ups in the popup)", () => {
  it("remembers one conversation per course for the signed-in user", async () => {
    await setChatSessionId("u1", "c1", "s1");
    await setChatSessionId("u1", "c2", "s2");
    expect(await getChatSessionId("u1", "c1")).toBe("s1");
    expect(await getChatSessionId("u1", "c2")).toBe("s2");
    await setChatSessionId("u1", "c1", null);
    expect(await getChatSessionId("u1", "c1")).toBeNull();
    expect(chrome.data[CHATS_KEY]).toEqual({
      userId: "u1",
      byCourse: { c2: "s2" },
    });
  });

  it("never returns another user's conversation", async () => {
    await setChatSessionId("u1", "c1", "s1");
    expect(await getChatSessionId("u2", "c1")).toBeNull();
    await setChatSessionId("u2", "c9", "s9");
    expect(chrome.data[CHATS_KEY]).toEqual({
      userId: "u2",
      byCourse: { c9: "s9" },
    });
  });

  it("is cleared on sign out", async () => {
    await saveSession({
      access_token: "t",
      expires_in: 60,
      user: { id: "u1", name: "A", email: "a@example.com" },
    });
    await setChatSessionId("u1", "c1", "s1");
    await clearSession();
    expect(chrome.data).toEqual({});
  });
});
