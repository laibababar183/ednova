import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BackendStatus from "./BackendStatus";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BackendStatus", () => {
  it("shows connected when /health succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ status: "ok", env: "development" }),
      })),
    );
    render(<BackendStatus />);
    expect(
      await screen.findByText("Backend connected (development)."),
    ).toBeTruthy();
  });

  it("shows a friendly message when the backend is down (NFR-11)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    render(<BackendStatus />);
    expect(await screen.findByText(/Backend is not reachable/)).toBeTruthy();
  });
});
