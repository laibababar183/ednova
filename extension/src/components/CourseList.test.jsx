import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSession } from "../session";
import { SessionContext } from "../session-context";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import CourseList from "./CourseList";

const COURSES = [
  {
    id: "c1",
    name: "Parallel and Distributed Computing",
    section: "B",
    sync_status: "success",
    last_synced_at: new Date(Date.now() - 5 * 60000).toISOString(),
    material_count: 59,
  },
  {
    id: "c2",
    name: "Software Testing",
    sync_status: "failed",
    last_synced_at: null,
    sync_error_message:
      "Google Classroom is not responding. EDNOVA will retry automatically.",
    material_count: 1,
  },
  {
    id: "c3",
    name: "SDA",
    sync_status: "pending",
    last_synced_at: null,
    material_count: 0,
  },
];

/** Signed-in context ke saath render. */
function renderList(props = {}, handleError = (err) => err.message) {
  return render(
    <SessionContext.Provider
      value={{ user: { name: "Ali" }, signOut: vi.fn(), handleError }}
    >
      <CourseList {...props} />
    </SessionContext.Provider>,
  );
}

/** Courses aur settings ke fake jawab. */
function routes(courses = COURSES, google = "active") {
  return {
    "GET /api/courses": { body: { courses } },
    "GET /api/settings": { body: { google: { status: google } } },
  };
}

beforeEach(async () => {
  installFakeChrome();
  await saveSession({
    access_token: "t",
    expires_in: 3600,
    user: { id: "u1", name: "Ali", email: "a@example.com" },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CourseList (FR-027, FR-012, Figure 4.17)", () => {
  it("shows every course with sync status, last update and indexed materials", async () => {
    mockFetch(routes());
    renderList();
    const rows = await screen.findAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const first = within(rows[0]);
    expect(first.getByText("Parallel and Distributed Computing")).toBeTruthy();
    expect(first.getByText("Section B")).toBeTruthy();
    expect(first.getByText("Up to date · 5 min ago")).toBeTruthy();
    expect(first.getByText("59 indexed materials")).toBeTruthy();
    const second = within(rows[1]);
    expect(second.getByText("Last update failed")).toBeTruthy();
    expect(second.getByText(/EDNOVA will retry automatically/)).toBeTruthy();
    expect(within(rows[2]).getByText("Waiting for first sync")).toBeTruthy();
  });

  it("filters courses by search text", async () => {
    mockFetch(routes());
    renderList();
    const search = await screen.findByRole("searchbox", {
      name: "Search courses",
    });
    fireEvent.change(search, { target: { value: "testing" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Software Testing")).toBeTruthy();
    fireEvent.change(search, { target: { value: "biology" } });
    expect(screen.getByText("No courses match your search.")).toBeTruthy();
  });

  it("opens a course when a handler is given", async () => {
    mockFetch(routes());
    const onOpenCourse = vi.fn();
    renderList({ onOpenCourse });
    fireEvent.click(
      await screen.findByRole("button", { name: /Software Testing/ }),
    );
    expect(onOpenCourse).toHaveBeenCalledWith(COURSES[1]);
  });

  it("asks to connect Google on the website when not connected (CON-03)", async () => {
    mockFetch(routes([], "not_connected"));
    const onOpenWebsite = vi.fn();
    renderList({ onOpenWebsite });
    expect(
      await screen.findByText(/Connect Google Classroom on the EDNOVA website/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open EDNOVA website" }),
    );
    expect(onOpenWebsite).toHaveBeenCalledWith("/dashboard");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("warns when Google access must be reconnected, but still lists courses", async () => {
    mockFetch(routes(COURSES, "reauth_required"));
    renderList();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "lost access to your Google account",
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("says so when the connected account has no courses", async () => {
    mockFetch(routes([], "active"));
    renderList();
    expect(
      await screen.findByText(
        "No courses found in your Google Classroom account.",
      ),
    ).toBeTruthy();
  });

  it("recovers from an API error with Try again", async () => {
    let failing = true;
    mockFetch({
      ...routes(),
      "GET /api/courses": () =>
        failing ? { throws: true } : { body: { courses: COURSES } },
    });
    renderList();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Cannot reach EDNOVA",
    );
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("listitem")).toHaveLength(3);
  });

  it("hands a 401 to the popup instead of showing an error", async () => {
    mockFetch({
      ...routes(),
      "GET /api/courses": {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    const handleError = vi.fn(() => null);
    renderList({}, handleError);
    await vi.waitFor(() => expect(handleError).toHaveBeenCalled());
    expect(handleError.mock.calls[0][0].status).toBe(401);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
