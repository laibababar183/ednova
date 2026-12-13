import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import GoogleResult from "./GoogleResult";

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("GoogleResult", () => {
  it("exchanges the one-time code once, saves the session and signs in", async () => {
    const { calls } = mockFetch({
      "POST /api/auth/google/session": {
        body: { access_token: "jwt-google", user: { id: "u1" } },
      },
    });
    const onSignedIn = vi.fn();
    render(
      <GoogleResult
        params={new URLSearchParams("code=one-time-1")}
        onSignedIn={onSignedIn}
      />,
    );

    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalled());
    expect(getToken()).toBe("jwt-google");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({ code: "one-time-1" });
  });

  it("does not send the same code twice when the effect re-runs (React StrictMode)", async () => {
    const { calls } = mockFetch({
      "POST /api/auth/google/session": {
        body: { access_token: "jwt-google", user: { id: "u1" } },
      },
    });
    const onSignedIn = vi.fn();
    const params = new URLSearchParams("code=one-time-2");
    const first = render(
      <GoogleResult params={params} onSignedIn={onSignedIn} />,
    );
    first.unmount();
    render(<GoogleResult params={params} onSignedIn={onSignedIn} />);

    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledTimes(1));
    expect(calls).toHaveLength(1);
  });

  it("shows an expired-link error with a way back", async () => {
    mockFetch({
      "POST /api/auth/google/session": {
        status: 400,
        body: {
          error: "invalid_code",
          message: "This sign-in link has expired. Please sign in again.",
        },
      },
    });
    render(
      <GoogleResult
        params={new URLSearchParams("code=old")}
        onSignedIn={vi.fn()}
      />,
    );
    expect(
      await screen.findByText(
        "This sign-in link has expired. Please sign in again.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to sign in" })).toBeTruthy();
  });

  it("confirms a Classroom connection and links to the dashboard", () => {
    mockFetch({});
    render(
      <GoogleResult
        params={new URLSearchParams("status=connected&mode=connect&courses=2")}
        onSignedIn={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain(
      "2 courses imported",
    );
    expect(
      screen
        .getByRole("link", { name: "Go to dashboard" })
        .getAttribute("href"),
    ).toBe("/dashboard");
  });

  it("explains a cancelled consent (UC-03 3a)", () => {
    mockFetch({});
    render(
      <GoogleResult
        params={new URLSearchParams("error=denied&mode=connect")}
        onSignedIn={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Nothing was connected",
    );
  });
});
