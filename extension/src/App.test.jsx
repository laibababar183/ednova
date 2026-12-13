import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { checkBackendHealth } from "./health";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("checkBackendHealth", () => {
  it("calls /health on the backend and returns its data", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ status: "ok" }),
    }));
    const result = await checkBackendHealth(fetchImpl, "http://api");
    expect(fetchImpl).toHaveBeenCalledWith("http://api/health");
    expect(result).toEqual({ ok: true, data: { status: "ok" } });
  });

  it("returns ok:false instead of throwing on network failure", async () => {
    const failing = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await checkBackendHealth(failing, "http://api")).toEqual({
      ok: false,
    });
  });
});

describe("App popup", () => {
  it("shows connected when the backend is up", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ status: "ok" }) })),
    );
    render(<App />);
    expect(await screen.findByText("Backend connected.")).toBeTruthy();
  });

  it("shows an error when the backend is down (NFR-11)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false })),
    );
    render(<App />);
    expect(await screen.findByText("Backend is not reachable.")).toBeTruthy();
  });
});
