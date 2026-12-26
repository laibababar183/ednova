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

  it("has a Materials tab next to Chat, Quiz and Notes that lists the indexed materials", async () => {
    mockFetch(
      routes({
        "GET /api/courses/c1/documents": {
          body: {
            documents: [
              {
                id: "d1",
                title: "Week5.pdf",
                source_type: "material",
                mime_type: "application/pdf",
                link: "https://drive.google.com/file/d/w5/view",
              },
            ],
          },
        },
      }),
    );
    render(<CourseWorkspace courseId="c1" onSignedOut={vi.fn()} />);
    await screen.findByRole("heading", {
      name: "SE-301 Software Architecture",
    });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Chat",
      "Quiz",
      "Notes & summaries",
      "Materials",
    ]);
    const tab = screen.getByRole("tab", { name: "Materials" });
    expect(tab.getAttribute("aria-selected")).toBe("false");
    fireEvent.click(tab);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(tab.className).toBe("tab active");
    const open = await screen.findByRole("link", {
      name: "Open Week5.pdf in a new tab",
    });
    expect(open.getAttribute("target")).toBe("_blank");
  });

  it("links to the class's performance dashboard (M-08)", async () => {
    mockFetch(routes());
    render(<CourseWorkspace courseId="c1" onSignedOut={vi.fn()} />);
    const link = await screen.findByRole("link", { name: "View performance" });
    expect(link.getAttribute("href")).toBe("/performance?course=c1");
  });

  it("a hidden class still opens from its link, marked Hidden (Hide class addition)", async () => {
    mockFetch(
      routes({
        "GET /api/courses": {
          body: { courses: [{ ...COURSE, hidden: true }] },
        },
      }),
    );
    render(<CourseWorkspace courseId="c1" onSignedOut={vi.fn()} />);
    await screen.findByRole("heading", {
      name: "SE-301 Software Architecture",
    });
    expect(screen.getByText("Hidden").className).toBe("chip");
    expect(screen.getByText(/does not update this class/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "View performance" })).toBeNull();
    const urls = globalThis.fetch.mock.calls.map(([url]) => String(url));
    expect(
      urls.some((u) => u.endsWith("/api/courses?include_hidden=true")),
    ).toBe(true);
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

  it("starts a meeting and opens its room (FR-013, API-10)", async () => {
    const { calls } = mockFetch(
      routes({
        "POST /api/courses/c1/meetings": {
          status: 201,
          body: {
            id: "LinkTok_123",
            share_url: "http://localhost:3000/meetings/LinkTok_123",
            status: "active",
          },
        },
      }),
    );
    const onOpenMeeting = vi.fn();
    render(
      <CourseWorkspace
        courseId="c1"
        onSignedOut={vi.fn()}
        onOpenMeeting={onOpenMeeting}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Start meeting" }),
    );
    // Figure 4.14 scene 2: form, waiting room pehle se on
    const toggle = screen.getByRole("switch", { name: "Enable waiting room" });
    expect(toggle.checked).toBe(true);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Create meeting" }));
    await waitFor(() =>
      expect(onOpenMeeting).toHaveBeenCalledWith("LinkTok_123"),
    );
    const post = calls.find((c) => c.method === "POST");
    expect(post.headers.Authorization).toBe("Bearer jwt-abc");
    expect(post.body).toEqual({ title: null, waiting_room: true });
  });

  it("sends the title and a waiting room turned off, and Cancel closes the form", async () => {
    const { calls } = mockFetch(
      routes({
        "POST /api/courses/c1/meetings": {
          status: 201,
          body: { id: "Lab_3", status: "active" },
        },
      }),
    );
    const onOpenMeeting = vi.fn();
    render(
      <CourseWorkspace
        courseId="c1"
        onSignedOut={vi.fn()}
        onOpenMeeting={onOpenMeeting}
      />,
    );
    const start = await screen.findByRole("button", { name: "Start meeting" });
    fireEvent.click(start);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Create a meeting" })).toBeNull();

    fireEvent.click(start);
    fireEvent.change(screen.getByLabelText("Meeting title (optional)"), {
      target: { value: "  Lab 3 discussion " },
    });
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable waiting room" }),
    );
    expect(
      screen.getByText("Anyone with the link joins straight away."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create meeting" }));
    await waitFor(() => expect(onOpenMeeting).toHaveBeenCalledWith("Lab_3"));
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      title: "Lab 3 discussion",
      waiting_room: false,
    });
  });

  it("shows an error with retry and never a link when creation fails (FR-013)", async () => {
    let attempts = 0;
    mockFetch(
      routes({
        "POST /api/courses/c1/meetings": () => {
          attempts += 1;
          return attempts === 1
            ? {
                status: 429,
                body: {
                  error: "rate_limited",
                  message:
                    "Too many requests. Please wait a minute and try again.",
                },
              }
            : { status: 201, body: { id: "Second_456" } };
        },
      }),
    );
    const onOpenMeeting = vi.fn();
    render(
      <CourseWorkspace
        courseId="c1"
        onSignedOut={vi.fn()}
        onOpenMeeting={onOpenMeeting}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Start meeting" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create meeting" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not start the meeting/);
    expect(alert.textContent).toMatch(/Too many requests/);
    expect(document.body.textContent).not.toMatch(/\/meetings\//);
    expect(onOpenMeeting).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(onOpenMeeting).toHaveBeenCalledWith("Second_456"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
