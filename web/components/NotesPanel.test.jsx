import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import NotesPanel from "./NotesPanel";

const LABEL =
  "AI-generated supplementary study aid. Check it against your course materials.";

/** Fake saved note. */
function note(overrides = {}) {
  return {
    id: "n1",
    course_id: "c1",
    kind: "summary",
    title: "Summary: Week5.pdf",
    topic: null,
    document_id: "d1",
    content: "# Summary\n- Point one [1]\n<script>alert(1)</script>",
    sources: [],
    coverage_note: "This covers the first 40 of 52 sections of the document.",
    label: LABEL,
    created_at: "2026-12-01T10:00:00Z",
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

describe("NotesPanel (FR-009, UC-07, BR-08)", () => {
  it("creates a document summary and shows it as plain text with label and coverage", async () => {
    const { calls } = mockFetch({
      "GET /api/courses/c1/notes": { body: { notes: [] } },
      "POST /api/courses/c1/study-tools": {
        body: {
          type: "summary",
          status: "generated",
          note: note(),
          message: note().coverage_note,
          label: LABEL,
        },
      },
    });
    const { container } = render(
      <NotesPanel
        courseId="c1"
        documents={[{ id: "d1", title: "Week5.pdf" }]}
        onSignedOut={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Summary"));
    fireEvent.click(screen.getByLabelText("One document"));
    fireEvent.change(screen.getByLabelText("Document"), {
      target: { value: "d1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create summary" }));

    expect(await screen.findByText("Summary: Week5.pdf")).toBeTruthy();
    expect(screen.getByText(LABEL)).toBeTruthy();
    expect(
      screen.getAllByText(
        "This covers the first 40 of 52 sections of the document.",
      ).length,
    ).toBeGreaterThan(0);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector(".note-content").textContent).toContain(
      "<script>alert(1)</script>",
    );
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      type: "summary",
      document_id: "d1",
    });
  });

  it("lists saved notes and shows insufficient-material messages", async () => {
    mockFetch({
      "GET /api/courses/c1/notes": {
        body: {
          notes: [note({ id: "n0", kind: "notes", title: "Notes: MVC" })],
        },
      },
      "POST /api/courses/c1/study-tools": {
        body: {
          type: "notes",
          status: "insufficient_course_content",
          message: "There isn't enough indexed material in this course.",
          label: LABEL,
        },
      },
    });
    render(<NotesPanel courseId="c1" documents={[]} onSignedOut={vi.fn()} />);
    expect(await screen.findByText("Notes: MVC")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Topic"), {
      target: { value: "cooking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create notes" }));
    expect(
      await screen.findByText(
        "There isn't enough indexed material in this course.",
      ),
    ).toBeTruthy();
  });
});
