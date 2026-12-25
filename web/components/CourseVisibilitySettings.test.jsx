import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { COURSES_CHANGED } from "@/lib/courseEvents";
import { mockFetch } from "@/test-utils/fetchMock";
import CourseVisibilitySettings, {
  classLabel,
} from "./CourseVisibilitySettings";

// Do classes ka naam same hai; section se alag pehchani jati hain
const COURSES = [
  { id: "c1", name: "BSSE Sp'26 SPM-VI-B", section: "6-B", hidden: false },
  { id: "c2", name: "Software Testing", section: "7-B", hidden: false },
  { id: "c3", name: "Software Testing", section: "5-A", hidden: true },
  { id: "c4", name: "Quran Seerah Fest", section: null, hidden: false },
];

beforeEach(() => setToken("jwt-abc"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Component render karke list aane tak intezar. */
async function renderLoaded(routes, onSignedOut = vi.fn()) {
  const { calls } = mockFetch({
    "GET /api/courses": { body: { courses: COURSES } },
    ...routes,
  });
  render(<CourseVisibilitySettings onSignedOut={onSignedOut} />);
  await screen.findByRole("list", { name: "Classes to show" });
  return calls;
}

describe("Settings > Classes on EDNOVA (Hide class, user-approved addition)", () => {
  it("lists every class with its section, ticked when shown", async () => {
    await renderLoaded();
    const list = screen.getByRole("list", { name: "Classes to show" });
    expect(
      within(list)
        .getAllByRole("checkbox")
        .map((box) => [box.parentElement.textContent, box.checked]),
    ).toEqual([
      ["BSSE Sp'26 SPM-VI-B, Section 6-B", true],
      ["Software Testing, Section 7-B", true],
      ["Software Testing, Section 5-A", false],
      ["Quran Seerah Fest", true],
    ]);
    expect(screen.getByText("3 of 4 shown")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(true);
    expect(classLabel({ name: "X", section: "" })).toBe("X");
  });

  it("saves all changes in one request and tells the sidebar", async () => {
    const listener = vi.fn();
    window.addEventListener(COURSES_CHANGED, listener);
    const calls = await renderLoaded({
      "POST /api/courses/visibility": {
        body: {
          courses: COURSES.map((c) => ({
            ...c,
            hidden: c.id === "c1" || c.id === "c2",
          })),
        },
      },
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "BSSE Sp'26 SPM-VI-B, Section 6-B",
      }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Software Testing, Section 7-B" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Software Testing, Section 5-A" }),
    );
    // c3 dobara untick: wapas saved halat, request mein nahi jayega
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Software Testing, Section 5-A" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Saved. 2 classes shown, 2 hidden.",
    );
    const post = calls.filter((c) => c.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0].body).toEqual({ hide: ["c1", "c2"], show: [] });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Save" }).disabled).toBe(true);
    window.removeEventListener(COURSES_CHANGED, listener);
  });

  it("shows a save error and keeps the ticks", async () => {
    await renderLoaded({
      "POST /api/courses/visibility": {
        status: 403,
        body: { error: "course_access_denied", message: "No access." },
      },
    });
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Software Testing, Section 5-A" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No access.");
    expect(
      screen.getByRole("checkbox", { name: "Software Testing, Section 5-A" })
        .checked,
    ).toBe(true);
  });

  it("signs out when the session has expired", async () => {
    mockFetch({
      "GET /api/courses": { status: 401, body: { message: "expired" } },
    });
    const onSignedOut = vi.fn();
    render(<CourseVisibilitySettings onSignedOut={onSignedOut} />);
    await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});
