import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import MaterialsPanel from "./MaterialsPanel";

const DOCS = [
  {
    id: "d1",
    title: "Lecture 7 - MPI.pdf",
    source_type: "material",
    mime_type: "application/pdf",
    link: "https://drive.google.com/file/d/abc/view",
    chunk_count: 14,
  },
  {
    id: "d2",
    title: "Assignment 2",
    source_type: "assignment",
    mime_type: null,
    link: "https://classroom.google.com/c/1/a/2/details",
    chunk_count: 3,
  },
  {
    id: "d3",
    title: "Bad link note",
    source_type: "announcement",
    mime_type: null,
    link: "javascript:alert(1)",
    chunk_count: 1,
  },
  {
    id: "d4",
    title: "Plain http deck",
    source_type: "material",
    mime_type:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    link: "http://docs.google.com/presentation/d/x",
    chunk_count: 2,
  },
];
const URL_PATH = "GET /api/courses/c1/documents";

beforeEach(() => setToken("jwt-abc"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MaterialsPanel (Materials tab, user-approved addition)", () => {
  it("shows a skeleton while loading, then the indexed materials with their kind", async () => {
    const { calls } = mockFetch({ [URL_PATH]: { body: { documents: DOCS } } });
    render(<MaterialsPanel courseId="c1" onSignedOut={vi.fn()} />);
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Loading materials…");
    expect(status.querySelectorAll(".skeleton").length).toBeGreaterThan(0);

    expect(
      await screen.findByRole("heading", { name: "Indexed materials (4)" }),
    ).toBeTruthy();
    const rows = screen.getAllByRole("listitem");
    expect(
      rows.map((li) => [
        li.querySelector(".chip").textContent,
        li.querySelector(".material-title").textContent,
      ]),
    ).toEqual([
      ["PDF", "Lecture 7 - MPI.pdf"],
      ["Assignment", "Assignment 2"],
      ["Announcement", "Bad link note"],
      ["PowerPoint", "Plain http deck"],
    ]);
    expect(calls.map((c) => c.path)).toEqual(["/api/courses/c1/documents"]);
  });

  it("opens safe links in a new tab with noopener noreferrer", async () => {
    mockFetch({ [URL_PATH]: { body: { documents: DOCS } } });
    render(<MaterialsPanel courseId="c1" onSignedOut={vi.fn()} />);
    const open = await screen.findByRole("link", {
      name: "Open Lecture 7 - MPI.pdf in a new tab",
    });
    expect(open.getAttribute("href")).toBe(
      "https://drive.google.com/file/d/abc/view",
    );
    expect(open.getAttribute("target")).toBe("_blank");
    expect(open.getAttribute("rel")).toBe("noopener noreferrer");
    expect(
      screen
        .getByRole("link", { name: "Open Assignment 2 in a new tab" })
        .getAttribute("href"),
    ).toBe("https://classroom.google.com/c/1/a/2/details");
  });

  it("hides the Open link for javascript: and http: links", async () => {
    mockFetch({ [URL_PATH]: { body: { documents: DOCS } } });
    render(<MaterialsPanel courseId="c1" onSignedOut={vi.fn()} />);
    await screen.findByText("Bad link note");
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /Bad link note/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Plain http deck/ })).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(document.querySelector('a[href^="http:"]')).toBeNull();
  });

  it("shows a clear message when nothing is indexed yet", async () => {
    mockFetch({ [URL_PATH]: { body: { documents: [] } } });
    render(<MaterialsPanel courseId="c1" onSignedOut={vi.fn()} />);
    expect(await screen.findByText(/^No materials indexed yet\./)).toBeTruthy();
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("shows an error with Try again that loads the list again", async () => {
    let fail = true;
    const { calls } = mockFetch({
      [URL_PATH]: () =>
        fail
          ? { status: 502, body: { message: "Something went wrong." } }
          : { body: { documents: DOCS.slice(0, 1) } },
    });
    render(<MaterialsPanel courseId="c1" onSignedOut={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Could not load the course materials.",
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "Indexed materials (1)" }),
    ).toBeTruthy();
    expect(calls).toHaveLength(2);
  });

  it("signs out when the session has expired", async () => {
    mockFetch({ [URL_PATH]: { status: 401, body: { message: "expired" } } });
    const onSignedOut = vi.fn();
    render(<MaterialsPanel courseId="c1" onSignedOut={onSignedOut} />);
    await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});
