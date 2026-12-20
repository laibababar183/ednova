import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, setToken } from "@/lib/auth";
import { takeReturnTo } from "@/lib/returnTo";
import { mockFetch } from "@/test-utils/fetchMock";
import ExtensionConnect, {
  SIGN_IN_MESSAGE,
  sendToExtension,
} from "./ExtensionConnect";

const USER = { id: "u1", name: "Ali", email: "student1@example.com" };

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.chrome;
});

describe("ExtensionConnect (FR-027, UC-02 1a, BR-01)", () => {
  it("gets a one-time code and hands only that code to the extension", async () => {
    const { calls } = mockFetch({
      "GET /api/auth/me": { body: USER },
      "POST /api/auth/extension-code": {
        status: 201,
        body: { code: "one-time-code", expires_in: 120 },
      },
    });
    const send = vi.fn(async () => ({ ok: true }));
    render(<ExtensionConnect extensionId="ext-id" send={send} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Connect extension" }),
    );
    expect(
      await screen.findByText(/The EDNOVA extension is signed in as/),
    ).toBeTruthy();
    expect(send).toHaveBeenCalledWith("ext-id", {
      type: SIGN_IN_MESSAGE,
      code: "one-time-code",
    });
    // Website ka apna JWT extension ko nahi jata
    expect(JSON.stringify(send.mock.calls)).not.toContain("jwt-abc");
    const post = calls.find((c) => c.path === "/api/auth/extension-code");
    expect(post.headers.Authorization).toBe("Bearer jwt-abc");
  });

  it("asks to sign in first and remembers to come back here", async () => {
    mockFetch({
      "GET /api/auth/me": {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in." },
      },
    });
    render(<ExtensionConnect extensionId="ext-id" send={vi.fn()} />);
    const link = await screen.findByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/login");
    expect(getToken()).toBeNull();
    expect(takeReturnTo()).toBe("/extension/connect");
  });

  it("shows the extension's error and lets the user retry", async () => {
    mockFetch({
      "GET /api/auth/me": { body: USER },
      "POST /api/auth/extension-code": {
        status: 201,
        body: { code: "c", expires_in: 120 },
      },
    });
    const send = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, message: "Sign-in link expired." })
      .mockResolvedValueOnce({ ok: true });
    render(<ExtensionConnect extensionId="ext-id" send={send} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect extension" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign-in link expired.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect extension" }));
    expect(
      await screen.findByText(/The EDNOVA extension is signed in as/),
    ).toBeTruthy();
  });

  it("explains when the extension is not installed", async () => {
    mockFetch({
      "GET /api/auth/me": { body: USER },
      "POST /api/auth/extension-code": {
        status: 201,
        body: { code: "c", expires_in: 120 },
      },
    });
    render(<ExtensionConnect extensionId="ext-id" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Connect extension" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "extension was not found",
    );
  });
});

describe("sendToExtension", () => {
  it("rejects without an extension id or chrome.runtime", async () => {
    await expect(sendToExtension("", {})).rejects.toThrow("not found");
    await expect(sendToExtension("ext-id", {})).rejects.toThrow("not found");
  });

  it("resolves with the extension reply and rejects on lastError", async () => {
    const runtime = {
      lastError: null,
      sendMessage: vi.fn((id, message, callback) => callback({ ok: true })),
    };
    window.chrome = { runtime };
    await expect(sendToExtension("ext-id", { a: 1 })).resolves.toEqual({
      ok: true,
    });
    expect(runtime.sendMessage).toHaveBeenCalledWith(
      "ext-id",
      { a: 1 },
      expect.any(Function),
    );

    runtime.sendMessage = vi.fn((id, message, callback) => {
      runtime.lastError = { message: "Could not establish connection." };
      callback(undefined);
    });
    await waitFor(() =>
      expect(sendToExtension("ext-id", {})).rejects.toThrow("not found"),
    );
  });
});
