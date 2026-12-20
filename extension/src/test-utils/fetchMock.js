import { vi } from "vitest";

/**
 * Route wala fake fetch (koi asli backend ya key nahi).
 * routes["GET /api/courses"] = { status, body } ya (requestBody) => ({ status, body }); `throws: true` network error.
 * { calls, fetchImpl } deta hai aur global fetch bhi isi se badal deta hai.
 */
export function mockFetch(routes) {
  const calls = [];
  const fetchImpl = vi.fn(async (url, options = {}) => {
    const parsed = new URL(url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({
      method,
      path: parsed.pathname,
      search: parsed.search,
      body,
      headers: options.headers || {},
    });
    let route = routes[`${method} ${parsed.pathname}`];
    if (typeof route === "function") route = route(body);
    if (route?.throws) throw new TypeError("Failed to fetch");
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
  vi.stubGlobal("fetch", fetchImpl);
  return { calls, fetchImpl };
}
