import { beforeEach, describe, expect, it } from "vitest";
import { ApiError, EXPIRED_MESSAGE, NETWORK_MESSAGE, apiRequest } from "./api";
import { SESSION_KEY, saveSession } from "./session";
import { installFakeChrome } from "./test-utils/fakeChrome";
import { mockFetch } from "./test-utils/fetchMock";

const AUTH = {
  access_token: "ednova-jwt",
  expires_in: 3600,
  user: { id: "u1", name: "Ali", email: "student1@example.com" },
};
const API = { apiUrl: "http://api" };

let chrome;
beforeEach(async () => {
  chrome = installFakeChrome();
  await saveSession(AUTH);
});

describe("apiRequest (CON-04, NFR-11, FT-12)", () => {
  it("sends the EDNOVA session token and JSON body to the backend only", async () => {
    const { calls, fetchImpl } = mockFetch({
      "POST /api/courses/c1/chat": { body: { status: "answered" } },
    });
    const data = await apiRequest(
      "/api/courses/c1/chat",
      { method: "POST", body: { question: "q" } },
      { ...API, fetchImpl },
    );
    expect(data).toEqual({ status: "answered" });
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/courses/c1/chat",
      body: { question: "q" },
      headers: {
        Authorization: "Bearer ednova-jwt",
        "Content-Type": "application/json",
      },
    });
  });

  it("sends no Content-Type or body on GET", async () => {
    const { calls, fetchImpl } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
    });
    await apiRequest("/api/courses", {}, { ...API, fetchImpl });
    expect(calls[0].headers).toEqual({ Authorization: "Bearer ednova-jwt" });
    expect(calls[0].body).toBeUndefined();
  });

  it("clears the session on 401 and reports an expired session", async () => {
    const { fetchImpl } = mockFetch({
      "GET /api/auth/me": {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    const err = await apiRequest(
      "/api/auth/me",
      {},
      { ...API, fetchImpl },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.message).toBe(EXPIRED_MESSAGE);
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
  });

  it("does not call the backend without a session", async () => {
    await chrome.storage.local.remove(SESSION_KEY);
    const { calls, fetchImpl } = mockFetch({});
    const err = await apiRequest(
      "/api/courses",
      {},
      { ...API, fetchImpl },
    ).catch((e) => e);
    expect(err.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("turns network failures into a generic retryable error", async () => {
    const { fetchImpl } = mockFetch({ "GET /api/courses": { throws: true } });
    const err = await apiRequest(
      "/api/courses",
      {},
      { ...API, fetchImpl },
    ).catch((e) => e);
    expect(err.status).toBe(0);
    expect(err.message).toBe(NETWORK_MESSAGE);
    expect(chrome.data[SESSION_KEY]).toBeDefined();
  });

  it("uses the backend's safe message and code, or a generic one", async () => {
    const { fetchImpl } = mockFetch({
      "GET /api/a": {
        status: 403,
        body: { error: "course_access_denied", message: "No access." },
      },
      "GET /api/b": { status: 500, body: null },
    });
    const a = await apiRequest("/api/a", {}, { ...API, fetchImpl }).catch(
      (e) => e,
    );
    expect([a.status, a.code, a.message]).toEqual([
      403,
      "course_access_denied",
      "No access.",
    ]);
    const b = await apiRequest("/api/b", {}, { ...API, fetchImpl }).catch(
      (e) => e,
    );
    expect([b.code, b.message]).toEqual([
      "request_failed",
      "Something went wrong. Please try again.",
    ]);
  });
});
