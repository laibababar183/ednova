import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockFetch } from "@/test-utils/fetchMock";
import { ApiError, apiRequest, googleSignInUrl } from "./api";
import { getToken, setToken } from "./auth";

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("apiRequest", () => {
  it("adds the saved session token and returns JSON", async () => {
    setToken("jwt-123");
    const { calls } = mockFetch({ "GET /api/auth/me": { body: { id: "u1" } } });
    expect(await apiRequest("/api/auth/me")).toEqual({ id: "u1" });
    expect(calls[0].headers.Authorization).toBe("Bearer jwt-123");
  });

  it("does not send the token for public calls", async () => {
    setToken("jwt-123");
    const { calls } = mockFetch({ "POST /api/auth/login": { body: {} } });
    await apiRequest("/api/auth/login", {
      method: "POST",
      body: { a: 1 },
      auth: false,
    });
    expect(calls[0].headers.Authorization).toBeUndefined();
    expect(calls[0].body).toEqual({ a: 1 });
  });

  it("turns backend errors into ApiError with code, message and fields", async () => {
    mockFetch({
      "POST /api/auth/register": {
        status: 400,
        body: {
          error: "validation_error",
          message: "Please check the highlighted fields.",
          fields: [{ field: "email", message: "bad" }],
        },
      },
    });
    const error = await apiRequest("/api/auth/register", {
      method: "POST",
      body: {},
      auth: false,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe("validation_error");
    expect(error.fields).toEqual([{ field: "email", message: "bad" }]);
  });

  it("clears the saved token on 401 (expired session)", async () => {
    setToken("expired");
    mockFetch({
      "GET /api/settings": {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in again." },
      },
    });
    await expect(apiRequest("/api/settings")).rejects.toMatchObject({
      status: 401,
    });
    expect(getToken()).toBeNull();
  });

  it("gives a friendly network error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(apiRequest("/api/courses")).rejects.toMatchObject({
      status: 0,
      code: "network_error",
    });
  });

  it("treats 207 partial results as data, not errors", async () => {
    mockFetch({
      "DELETE /api/account/data": { status: 207, body: { status: "partial" } },
    });
    expect(
      await apiRequest("/api/account/data", { method: "DELETE", body: {} }),
    ).toEqual({ status: "partial" });
  });

  it("builds the Google sign-in URL on the backend", () => {
    expect(googleSignInUrl()).toBe(
      "http://localhost:8000/api/auth/google/start",
    );
  });
});
