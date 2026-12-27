import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { COURSES_CHANGED } from "@/lib/courseEvents";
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

    expect(await screen.findByText("Welcome back, Ali")).toBeTruthy();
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
    // Tile: status chip aur aakhri kamyab update alag line mein, materials ki ginti bhi
    expect(screen.getByText("Up to date")).toBeTruthy();
    expect(screen.getAllByText(/^Last updated /)).toHaveLength(1);
    expect(screen.getByText("Not updated yet")).toBeTruthy();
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
});

describe("Dashboard course sync (FR-012, M-03)", () => {
  it("explains a failed update but keeps the last successful time (BR-05)", async () => {
    mockFetch(
      dashboardRoutes(CONNECTED, [
        {
          id: "c3",
          name: "AI-210 Machine Learning",
          sync_status: "failed",
          last_synced_at: "2026-12-01T10:00:00Z",
          sync_error: "google_quota_exceeded",
          sync_error_message:
            "Google Classroom is busy right now. EDNOVA will try again automatically.",
        },
      ]),
    );
    render(<Dashboard onSignedOut={vi.fn()} />);
    // BR-05: fail hone par bhi aakhri kamyab update ka waqt dikhta hai
    expect(await screen.findByText("Last update failed")).toBeTruthy();
    expect(screen.getByText(/^Last updated /)).toBeTruthy();
    expect(screen.getByText(/Google Classroom is busy right now/)).toBeTruthy();
  });

  it("starts a manual sync and refreshes the status", async () => {
    let synced = false;
    const { calls } = mockFetch({
      ...dashboardRoutes(CONNECTED),
      "GET /api/courses": () => ({
        body: {
          courses: [
            {
              id: "c2",
              name: "CS-305 Algorithms",
              sync_status: synced ? "success" : "failed",
              last_synced_at: "2026-12-01T10:00:00Z",
            },
          ],
        },
      }),
      "POST /api/courses/c2/sync": () => {
        synced = true;
        return {
          status: 202,
          body: { status: "syncing", message: "Updating course content." },
        };
      },
    });
    render(<Dashboard onSignedOut={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sync CS-305 Algorithms now" }),
    );

    expect(await screen.findByText("Updating course content.")).toBeTruthy();
    expect(await screen.findByText(/Up to date/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("shows the cooldown message when syncing again too soon", async () => {
    mockFetch({
      ...dashboardRoutes(CONNECTED, [COURSES[1]]),
      "POST /api/courses/c2/sync": {
        status: 429,
        body: {
          error: "sync_too_soon",
          message:
            "This course was updated a moment ago. Please try again in a few minutes.",
        },
      },
    });
    render(<Dashboard onSignedOut={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sync CS-305 Algorithms now" }),
    );
    expect(await screen.findByText(/updated a moment ago/)).toBeTruthy();
  });

  it("hides Sync now until Google is connected", async () => {
    mockFetch(dashboardRoutes(NOT_CONNECTED, [COURSES[1]]));
    render(<Dashboard onSignedOut={vi.fn()} />);
    await screen.findByText("CS-305 Algorithms");
    expect(screen.queryByRole("button", { name: /Sync .* now/ })).toBeNull();
  });

  it("refreshes automatically while a course is still syncing", async () => {
    let calls = 0;
    mockFetch({
      ...dashboardRoutes(CONNECTED),
      "GET /api/courses": () => {
        calls += 1;
        return {
          body: {
            courses: [
              {
                ...COURSES[0],
                sync_status: calls < 3 ? "syncing" : "success",
                last_synced_at: calls < 3 ? null : "2026-12-02T10:00:00Z",
              },
            ],
          },
        };
      },
    });
    render(<Dashboard onSignedOut={vi.fn()} pollInterval={10} />);
    expect(await screen.findByText(/Up to date/)).toBeTruthy();
    expect(calls).toBe(3);
  });

  it("stops polling after the limit when sync never finishes", async () => {
    let calls = 0;
    mockFetch({
      ...dashboardRoutes(CONNECTED),
      "GET /api/courses": () => {
        calls += 1;
        return { body: { courses: [COURSES[0]] } };
      },
    });
    render(<Dashboard onSignedOut={vi.fn()} pollInterval={5} maxPolls={2} />);
    await screen.findByText("Waiting for first sync");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBe(3); // pehla load + 2 refresh, phir band
  });
});

describe("Dashboard Hide class (user-approved addition)", () => {
  const ALL = [
    { ...COURSES[1], id: "c2", hidden: false },
    {
      id: "c3",
      name: "Old Calculus",
      section: "1-B",
      sync_status: "success",
      last_synced_at: "2026-10-01T10:00:00Z",
      hidden: true,
    },
  ];

  it("asks for hidden classes too and shows them under a collapsed Hidden classes (N)", async () => {
    mockFetch(dashboardRoutes(CONNECTED, ALL));
    render(<Dashboard onSignedOut={vi.fn()} />);
    await screen.findByText("CS-305 Algorithms");
    const urls = globalThis.fetch.mock.calls.map(([url]) => String(url));
    expect(
      urls.some((u) => u.endsWith("/api/courses?include_hidden=true")),
    ).toBe(true);
    const details = screen.getByText("Hidden classes (1)").closest("details");
    expect(details.open).toBe(false);
    expect(details.textContent).toContain("Old Calculus");
    const main = screen.getAllByRole("list")[0];
    expect(main.textContent).not.toContain("Old Calculus");
    // Hidden tile par Sync now nahi
    expect(
      screen.queryByRole("button", { name: "Sync Old Calculus now" }),
    ).toBeNull();
  });

  it("hides a class from the tile menu, moves it and tells the sidebar", async () => {
    const listener = vi.fn();
    window.addEventListener(COURSES_CHANGED, listener);
    const { calls } = mockFetch({
      ...dashboardRoutes(CONNECTED, ALL),
      "PATCH /api/courses/c2": (body) => ({
        body: { ...ALL[0], hidden: body.hidden },
      }),
    });
    render(<Dashboard onSignedOut={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: "More options for CS-305 Algorithms",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide class" }));

    expect(
      (await screen.findByText(/is hidden\. You can find it/)).textContent,
    ).toBe(
      "CS-305 Algorithms is hidden. You can find it under Hidden classes.",
    );
    expect(calls.find((c) => c.method === "PATCH").body).toEqual({
      hidden: true,
    });
    expect(screen.getByText("Hidden classes (2)")).toBeTruthy();
    expect(
      screen.getByText(
        "All your classes are hidden. Open Hidden classes below to show them again.",
      ),
    ).toBeTruthy();
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(COURSES_CHANGED, listener);
  });

  it("unhides a class from the Hidden classes section", async () => {
    const { calls } = mockFetch({
      ...dashboardRoutes(CONNECTED, ALL),
      "PATCH /api/courses/c3": (body) => ({
        body: { ...ALL[1], hidden: body.hidden },
      }),
    });
    render(<Dashboard onSignedOut={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Unhide Old Calculus" }),
    );
    await screen.findByText(/Old Calculus is shown again/);
    expect(calls.find((c) => c.method === "PATCH").body).toEqual({
      hidden: false,
    });
    expect(screen.queryByText(/^Hidden classes/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sync Old Calculus now" }),
    ).toBeTruthy();
  });
});
