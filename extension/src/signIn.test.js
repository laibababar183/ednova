import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeChrome } from "./test-utils/fakeChrome";
import { SESSION_KEY } from "./session";
import { SIGN_IN_MESSAGE, exchangeCode, handleExternalMessage } from "./signIn";

const WEB = "http://localhost:3000";
const AUTH = {
  access_token: "ednova-jwt",
  token_type: "bearer",
  expires_in: 3600,
  user: { id: "u1", name: "Ali", email: "student1@example.com" },
};

/** Fake fetch jo diya hua jawab deta hai. */
function fakeFetch(status, body) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }));
}

let chrome;
beforeEach(() => {
  chrome = installFakeChrome();
});

describe("exchangeCode", () => {
  it("posts the code to the extension-token endpoint", async () => {
    const fetchImpl = fakeFetch(200, AUTH);
    expect(await exchangeCode("abc", fetchImpl, "http://api")).toEqual(AUTH);
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://api/api/auth/extension-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: "abc" }),
      },
    );
  });

  it("turns backend and network errors into user messages", async () => {
    await expect(
      exchangeCode(
        "x",
        fakeFetch(400, { error: "invalid_code", message: "Link expired." }),
        "http://api",
      ),
    ).rejects.toThrow("Link expired.");
    const offline = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(exchangeCode("x", offline, "http://api")).rejects.toThrow(
      "Cannot reach EDNOVA",
    );
  });
});

describe("handleExternalMessage (FR-027, UC-02 1a, BR-01)", () => {
  const message = { type: SIGN_IN_MESSAGE, code: "one-time" };

  it("signs in with a code from the EDNOVA website and saves the session", async () => {
    const exchange = vi.fn(async () => AUTH);
    const reply = await handleExternalMessage(
      message,
      { origin: WEB, url: `${WEB}/extension/connect` },
      { webOrigin: WEB, exchange },
    );
    expect(reply).toEqual({ ok: true, email: "student1@example.com" });
    expect(exchange).toHaveBeenCalledWith("one-time");
    expect(chrome.data[SESSION_KEY].token).toBe("ednova-jwt");
  });

  it("rejects messages from any other origin without calling the backend", async () => {
    const exchange = vi.fn();
    for (const sender of [
      { origin: "https://evil.example.com" },
      { url: "https://evil.example.com/x" },
      {},
    ]) {
      const reply = await handleExternalMessage(message, sender, {
        webOrigin: WEB,
        exchange,
      });
      expect(reply.ok).toBe(false);
    }
    expect(exchange).not.toHaveBeenCalled();
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
  });

  it("falls back to sender.url when origin is missing", async () => {
    const reply = await handleExternalMessage(
      message,
      { url: `${WEB}/extension/connect` },
      { webOrigin: WEB, exchange: async () => AUTH },
    );
    expect(reply.ok).toBe(true);
  });

  it("rejects malformed messages", async () => {
    const exchange = vi.fn();
    for (const bad of [
      null,
      { type: "other", code: "c" },
      { type: SIGN_IN_MESSAGE },
      { type: SIGN_IN_MESSAGE, code: "" },
      { type: SIGN_IN_MESSAGE, code: 123 },
      { type: SIGN_IN_MESSAGE, code: "x".repeat(201) },
    ]) {
      expect(
        (
          await handleExternalMessage(
            bad,
            { origin: WEB },
            { webOrigin: WEB, exchange },
          )
        ).ok,
      ).toBe(false);
    }
    expect(exchange).not.toHaveBeenCalled();
  });

  it("reports a failed exchange and saves nothing", async () => {
    const reply = await handleExternalMessage(
      message,
      { origin: WEB },
      {
        webOrigin: WEB,
        exchange: async () => {
          throw new Error("Link expired.");
        },
      },
    );
    expect(reply).toEqual({ ok: false, message: "Link expired." });
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
  });
});

describe("background worker", () => {
  it("registers an external message listener that answers asynchronously", async () => {
    vi.resetModules();
    const { onExternalMessage } = await import("./background");
    expect(chrome.externalListeners).toContain(onExternalMessage);
    const sendResponse = vi.fn();
    expect(
      onExternalMessage(
        {},
        { origin: "https://evil.example.com" },
        sendResponse,
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false }),
      ),
    );
  });
});
