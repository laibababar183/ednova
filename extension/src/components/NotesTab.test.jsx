import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSession } from "../session";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import { TEST_USER, renderWithSession } from "../test-utils/renderWithSession";
import NotesTab from "./NotesTab";
import { DEFAULT_AI_LABEL } from "./study/AiLabel";

const COURSE = { id: "c1", name: "Software Testing" };
const DOCS = [{ id: "d1", title: "Week5.pdf" }];
const BASE = "/api/courses/c1";

/** Fake saved note. */
function note(overrides = {}) {
  return {
    id: "n1",
    course_id: "c1",
    kind: "notes",
    title: "Notes: regression testing",
    topic: "regression testing",
    document_id: null,
    content:
      "# Regression testing\n- Re-run old tests [1]\n<script>window.hacked = true</script>",
    sources: [
      {
        index: 1,
        title: "Lecture 9",
        link: null,
        snippet: "",
        score: 0.5,
        cited: true,
      },
    ],
    coverage_note: null,
    label: DEFAULT_AI_LABEL,
    created_at: "2026-12-21T10:00:00Z",
    ...overrides,
  };
}

let chrome;
beforeEach(async () => {
  chrome = installFakeChrome();
  await saveSession({ access_token: "t", expires_in: 3600, user: TEST_USER });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete window.hacked;
});

describe("NotesTab (FR-009, UC-07, BR-08)", () => {
  it("generates topic notes and shows them as plain text with the AI label", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/notes`]: { body: { notes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: {
          type: "notes",
          status: "generated",
          note: note(),
          label: DEFAULT_AI_LABEL,
        },
      },
    });
    const { container } = renderWithSession(
      <NotesTab course={COURSE} documents={DOCS} />,
    );
    await screen.findByText("No notes yet.");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "regression testing" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate notes" }));

    expect(await screen.findByText("Notes: regression testing")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe(DEFAULT_AI_LABEL);
    expect(container.querySelector("script")).toBeNull();
    expect(window.hacked).toBeUndefined();
    expect(container.querySelector(".note-content").textContent).toContain(
      "<script>",
    );
    expect(container.querySelector("details").open).toBe(true);
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      type: "notes",
      topic: "regression testing",
    });
    expect(Object.keys(chrome.data)).toEqual(["ednova_session"]);
  });

  it("summarises one document and shows the coverage note", async () => {
    const coverage = "This covers the first 40 of 52 sections of the document.";
    const { calls } = mockFetch({
      [`GET ${BASE}/notes`]: { body: { notes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: {
          type: "summary",
          status: "generated",
          message: coverage,
          note: note({
            id: "n2",
            kind: "summary",
            title: "Summary: Week5.pdf",
            coverage_note: coverage,
          }),
        },
      },
    });
    renderWithSession(<NotesTab course={COURSE} documents={DOCS} />);
    await screen.findByText("No notes yet.");
    fireEvent.click(screen.getByLabelText("Summary"));
    fireEvent.click(screen.getByLabelText("One document"));
    fireEvent.change(screen.getByRole("combobox", { name: "Document" }), {
      target: { value: "d1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate summary" }));
    expect(await screen.findByText("Summary: Week5.pdf")).toBeTruthy();
    expect(screen.getAllByText(coverage).length).toBe(2);
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      type: "summary",
      document_id: "d1",
    });
  });

  it("shows the backend message when the course has no matching material (BR-04)", async () => {
    mockFetch({
      [`GET ${BASE}/notes`]: { body: { notes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: {
          type: "notes",
          status: "insufficient_course_content",
          message:
            "There isn't enough indexed material in this course for that topic yet.",
        },
      },
    });
    renderWithSession(<NotesTab course={COURSE} documents={DOCS} />);
    await screen.findByText("No notes yet.");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "cooking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate notes" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "isn't enough indexed material",
    );
    expect(screen.getByText("No notes yet.")).toBeTruthy();
  });

  it("asks for a topic before calling the backend", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/notes`]: { body: { notes: [] } },
    });
    renderWithSession(<NotesTab course={COURSE} documents={[]} />);
    await screen.findByText("No notes yet.");
    fireEvent.click(screen.getByRole("button", { name: "Generate notes" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter a topic or choose a document.",
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(screen.getByLabelText("One document").disabled).toBe(true);
  });

  it("lists saved notes with their label and retries after an error", async () => {
    let failing = true;
    mockFetch({
      [`GET ${BASE}/notes`]: () =>
        failing ? { throws: true } : { body: { notes: [note()] } },
    });
    renderWithSession(<NotesTab course={COURSE} documents={DOCS} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Cannot reach EDNOVA",
    );
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Notes: regression testing")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe(DEFAULT_AI_LABEL);
  });

  it("hands a 401 to the popup", async () => {
    mockFetch({
      [`GET ${BASE}/notes`]: {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    const handleError = vi.fn(() => null);
    renderWithSession(<NotesTab course={COURSE} documents={DOCS} />, {
      handleError,
    });
    await waitFor(() => expect(handleError).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
