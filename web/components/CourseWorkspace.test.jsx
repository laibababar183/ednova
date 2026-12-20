import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import CourseWorkspace from "./CourseWorkspace";

const COURSE = {
  id: "c1",
  name: "SE-301 Software Architecture",
  sync_status: "success",
  last_synced_at: "2026-12-01T10:00:00Z",
};

/** Workspace aur tabs ke fake jawab. */
function routes(overrides = {}) {
  return {
    "GET /api/courses": { body: { courses: [COURSE] } },
    "GET /api/courses/c1/documents": {
      body: { documents: [{ id: "d1", title: "Week5.pdf" }] },
    },
    "GET /api/courses/c1/chat-sessions": { body: { sessions: [] } },
    "GET /api/courses/c1/quizzes": { body: { quizzes: [] } },
    "GET /api/courses/c1/notes": { body: { notes: [] } },
    ...overrides,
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

describe("CourseWorkspace (FR-005, UC-04..UC-07)", () => {
  it("shows the selected course with last update and switches tabs", async () => {
    mockFetch(routes());
    render(<CourseWorkspace courseId="c1" onSignedOut={vi.fn()} />);

    expect(
      await screen.findByRole("heading", {
        name: "SE-301 Software Architecture",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/Course content last updated/)).toBeTruthy();
    expect(screen.getByLabelText("Your question")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Quiz" }));
    expect(
      await screen.findByRole("button", { name: "Generate quiz" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Notes & summaries" }));
    expect(
      await screen.findByRole("button", { name: "Create notes" }),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Notes & summaries" })).toBeTruthy();
  });

  it("shows an error for a course the user cannot access (NFR-05)", async () => {
    mockFetch(
      routes({
        "GET /api/courses/c1/documents": {
          status: 403,
          body: {
            error: "course_access_denied",
            message: "You do not have access to this course.",
          },
        },
      }),
    );
    render(<CourseWorkspace courseId="c1" onSignedOut={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You do not have access to this course.",
    );
    expect(
      screen.getByRole("link", { name: "Back to dashboard" }),
    ).toBeTruthy();
  });

  it("signs out on an expired session", async () => {
    mockFetch(
      routes({
        "GET /api/courses": {
          status: 401,
          body: { error: "unauthorized", message: "Please sign in again." },
        },
      }),
    );
    const onSignedOut = vi.fn();
    render(<CourseWorkspace courseId="c1" onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});
