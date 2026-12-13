import { describe, expect, it } from "vitest";
import { checkBackendHealth } from "./health";

/** Test ke liye fake fetch banata hai jo diya hua response deta hai. */
function fakeFetch(response) {
  return async () => response;
}

describe("checkBackendHealth", () => {
  it("returns data when backend answers 200", async () => {
    const result = await checkBackendHealth(
      fakeFetch({
        ok: true,
        json: async () => ({ status: "ok", env: "development" }),
      }),
      "http://api",
    );
    expect(result).toEqual({
      ok: true,
      data: { status: "ok", env: "development" },
    });
  });

  it("returns ok:false on a non-2xx response", async () => {
    const result = await checkBackendHealth(
      fakeFetch({ ok: false }),
      "http://api",
    );
    expect(result).toEqual({ ok: false });
  });

  it("returns ok:false instead of throwing when the network fails", async () => {
    const failing = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await checkBackendHealth(failing, "http://api")).toEqual({
      ok: false,
    });
  });

  it("calls the /health path on the given base URL", async () => {
    let calledWith;
    await checkBackendHealth(async (url) => {
      calledWith = url;
      return { ok: false };
    }, "http://api");
    expect(calledWith).toBe("http://api/health");
  });
});
