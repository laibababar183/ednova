import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSession } from "../session";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import { TEST_USER, renderWithSession } from "../test-utils/renderWithSession";
import CourseView from "./CourseView";

const COURSE = {
  id: "c1",
  name: "Software Testing",
  sync_status: "success",
  last_synced_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
};
const ROUTES = {
  "GET /api/courses/c1/documents": {
    body: {
      documents: [
        {
          id: "d1",
          title: "Week5.pdf",
          source_type: "material",
          mime_type: "application/pdf",
          link: null,
          chunk_count: 3,
        },
      ],
    },
  },
  "GET /api/courses/c1/notes": { body: { notes: [] } },
  "GET /api/courses/c1/quizzes": { body: { quizzes: [] } },
};

beforeEach(async () => {
  installFakeChrome();
  await saveSession({ access_token: "t", expires_in: 3600, user: TEST_USER });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CourseView (FR-005, FR-027, UI-07, Figure 4.17)", () => {
  it("shows the course, its last sync, the chat tab, and navigation", async () => {
    mockFetch(ROUTES);
    const onBack = vi.fn();
    const onOpenWebsite = vi.fn();
    renderWithSession(
      <CourseView
        course={COURSE}
        onBack={onBack}
        onOpenWebsite={onOpenWebsite}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Software Testing" }),
    ).toBeTruthy();
    expect(screen.getByText("Up to date · updated 3 h ago")).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Chat" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      await screen.findByRole("textbox", {
        name: "Ask a question about this course",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open on website" }));
    expect(onOpenWebsite).toHaveBeenCalledWith("/courses/c1");
    fireEvent.click(screen.getByRole("button", { name: "Back to courses" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("switches tabs, loads documents once and keeps work when switching back", async () => {
    const { calls } = mockFetch(ROUTES);
    renderWithSession(<CourseView course={COURSE} onBack={vi.fn()} />);
    const box = await screen.findByRole("textbox", {
      name: "Ask a question about this course",
    });
    fireEvent.change(box, { target: { value: "half-written question" } });
    expect(calls.some((c) => c.path.endsWith("/documents"))).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
    expect(
      await screen.findByRole("button", { name: "Generate notes" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Quiz" }));
    expect(
      await screen.findByRole("button", { name: "Generate quiz" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Materials" }));
    expect(await screen.findByText("Week5.pdf")).toBeTruthy();
    expect(calls.filter((c) => c.path.endsWith("/documents"))).toHaveLength(1);

    fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
    await waitFor(() =>
      expect(
        screen.getByRole("textbox", {
          name: "Ask a question about this course",
        }).value,
      ).toBe("half-written question"),
    );
  });
});
