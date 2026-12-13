import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import Dashboard from "./Dashboard";

const USER = { id: "u1", name: "Ali", email: "student1@example.com" };
const NOT_CONNECTED = { google: { status: "not_connected" } };
const CONNECTED = {
  google: { status: "active", email: "student1@example.com" },
};
const COURSES = [
  {
    id: "c1",
    name: "SE-301 Software Architecture",
    section: "A",
    sync_status: "pending",
    last_synced_at: null,
  },
  {
    id: "c2",
    name: "CS-305 Algorithms",
    sync_status: "success",
    last_synced_at: "2026-12-01T10:00:00Z",
  },
];

/** Dashboard ke teeno API calls ke fake jawab. */
function dashboardRoutes(settings, courses = []) {
  return {
    "GET /api/auth/me": { body: USER },
    "GET /api/settings": { body: settings },
    "GET /api/courses": { body: { courses } },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Dashboard (FR-023)", () => {
  it("asks to connect Google when not connected and opens the consent URL", async () => {
    mockFetch({
      ...dashboardRoutes(NOT_CONNECTED),
      "GET /api/google/connect": {
        body: { url: "https://accounts.google.test/auth?state=s" },
      },
    });
    const redirect = vi.fn();
    render(<Dashboard onSignedOut={vi.fn()} redirect={redirect} />);

    expect(await screen.findByText("Welcome, Ali")).toBeTruthy();
    expect(
      screen.getByText(
        "No courses yet. Connect Google Classroom to import them.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Connect Google Classroom" }),
    );
    await vi.waitFor(() =>
      expect(redirect).toHaveBeenCalledWith(
        "https://accounts.google.test/auth?state=s",
      ),
    );
  });

  it("lists courses with their sync status (FR-005, FR-012)", async () => {
    mockFetch(dashboardRoutes(CONNECTED, COURSES));
    render(<Dashboard onSignedOut={vi.fn()} />);

    expect(
      await screen.findByText("SE-301 Software Architecture"),
    ).toBeTruthy();
    expect(
      screen.getByText("Google Classroom connected as student1@example.com."),
    ).toBeTruthy();
    expect(screen.getByText("Section A")).toBeTruthy();
    expect(screen.getByText("Waiting for first sync")).toBeTruthy();
    expect(screen.getByText(/Up to date · Last updated/)).toBeTruthy();
  });

  it("asks to reconnect when Google access expired", async () => {
    mockFetch(
      dashboardRoutes({
        google: { status: "reauth_required", email: "student1@example.com" },
      }),
    );
    render(<Dashboard onSignedOut={vi.fn()} />);
    expect(
      await screen.findByRole("button", { name: "Reconnect Google" }),
    ).toBeTruthy();
  });

  it("sends the user to sign in when the session expired (UC-02 1a)", async () => {
    mockFetch({
      ...dashboardRoutes(CONNECTED),
      "GET /api/auth/me": {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in again." },
      },
    });
    const onSignedOut = vi.fn();
    render(<Dashboard onSignedOut={onSignedOut} />);
    await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });

  it("shows a retry option when loading fails", async () => {
    mockFetch({
      ...dashboardRoutes(CONNECTED),
      "GET /api/courses": {
        status: 502,
        body: {
          error: "google_unavailable",
          message: "Google is not responding.",
        },
      },
    });
    render(<Dashboard onSignedOut={vi.fn()} />);
    expect(await screen.findByText("Google is not responding.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("signs out by clearing the session", async () => {
    mockFetch(dashboardRoutes(CONNECTED));
    const onSignedOut = vi.fn();
    render(<Dashboard onSignedOut={onSignedOut} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(getToken()).toBeNull();
    expect(onSignedOut).toHaveBeenCalled();
  });
});
