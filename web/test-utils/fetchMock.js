import { vi } from "vitest";

/**
 * Tests ke liye route-based fake fetch. Koi asli backend ya key nahi chahiye.
 * routes["GET /api/courses"] = { status, body }  ya  (requestBody) => ({ status, body })
 * Returns { calls } jis mein har request ka method, path, body aur headers hota hai.
 */
export function mockFetch(routes) {
  const calls = [];
  const fn = vi.fn(async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({
      method,
      path: parsed.pathname,
      body,
      headers: options.headers || {},
    });

    let route = routes[`${method} ${parsed.pathname}`];
    if (typeof route === "function") route = route(body);
    if (!route) {
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: "not_found", message: "Not found" }),
      };
    }
    const status = route.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => route.body,
    };
  });
  vi.stubGlobal("fetch", fn);
  return { calls };
}
