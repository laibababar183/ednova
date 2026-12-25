import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import CourseList from "./CourseList";

const COURSE = {
  id: "c1",
  name: "Parallel Computing",
  section: "BSCS-7A",
  alternate_link: "https://classroom.example.com/c/1",
  sync_status: "success",
  last_synced_at: "2026-12-20T10:00:00Z",
  material_count: 12,
};

afterEach(() => cleanup());

describe("CourseList tiles (design system tile pattern, FR-005, FR-012)", () => {
  it("shows the name, section, sync chip, last update and materials, and the whole tile opens the course", () => {
    render(
      <CourseList courses={[COURSE]} emptyMessage="none" onSync={vi.fn()} />,
    );
    const tile = screen.getByRole("listitem");
    expect(tile.className).toBe("course-tile");
    const open = within(tile).getByRole("link", {
      name: "Open Parallel Computing",
    });
    expect(open.getAttribute("href")).toBe("/courses/c1");
    expect(open.className).toBe("course-tile-link");
    expect(within(tile).getByText("Section BSCS-7A")).toBeTruthy();
    expect(within(tile).getByText("Up to date").className).toBe(
      "sync sync-success",
    );
    expect(within(tile).getByText(/^Last updated /)).toBeTruthy();
    expect(within(tile).getByText("12 materials indexed")).toBeTruthy();
    expect(
      within(tile)
        .getByRole("link", {
          name: "Open Parallel Computing in Google Classroom",
        })
        .getAttribute("target"),
    ).toBe("_blank");
  });

  it("Sync now sits inside the tile but outside the course link, so it only syncs", () => {
    const onSync = vi.fn();
    render(
      <CourseList courses={[COURSE]} emptyMessage="none" onSync={onSync} />,
    );
    const sync = screen.getByRole("button", {
      name: "Sync Parallel Computing now",
    });
    expect(sync.closest(".course-tile")).toBeTruthy();
    expect(sync.closest("a")).toBeNull();
    expect(sync.closest(".course-tile-actions")).toBeTruthy();
    fireEvent.click(sync);
    expect(onSync).toHaveBeenCalledWith("c1");
  });

  it("shows one material in the singular, a failure reason, and no Sync button without onSync", () => {
    render(
      <CourseList
        courses={[
          {
            ...COURSE,
            alternate_link: null,
            material_count: 1,
            sync_status: "failed",
            sync_error_message: "Google Classroom is busy right now.",
          },
        ]}
        emptyMessage="none"
      />,
    );
    expect(screen.getByText("1 material indexed")).toBeTruthy();
    expect(
      screen.getByText("Google Classroom is busy right now."),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.querySelector(".course-tile-actions")).toBeNull();
  });

  it("shows the empty message when there are no courses", () => {
    render(<CourseList courses={[]} emptyMessage="No courses yet." />);
    expect(screen.getByText("No courses yet.")).toBeTruthy();
  });
});

describe("CourseList Hide class menu (user-approved addition)", () => {
  it("the ⋮ menu hides a class and Escape closes it with focus back", () => {
    const onToggleHidden = vi.fn();
    render(
      <CourseList
        courses={[COURSE]}
        emptyMessage="none"
        onSync={vi.fn()}
        onToggleHidden={onToggleHidden}
      />,
    );
    const more = screen.getByRole("button", {
      name: "More options for Parallel Computing",
    });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Hide class" })).toBeNull();
    expect(document.activeElement).toBe(more);

    fireEvent.click(more);
    fireEvent.click(screen.getByRole("button", { name: "Hide class" }));
    expect(onToggleHidden).toHaveBeenCalledWith(COURSE);
    expect(screen.queryByRole("button", { name: "Hide class" })).toBeNull();
  });

  it("a hidden tile offers Unhide instead of Sync now", () => {
    const onToggleHidden = vi.fn();
    const hidden = { ...COURSE, hidden: true };
    render(
      <CourseList
        courses={[hidden]}
        emptyMessage="none"
        onSync={vi.fn()}
        onToggleHidden={onToggleHidden}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Sync / })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Unhide Parallel Computing" }),
    );
    expect(onToggleHidden).toHaveBeenCalledWith(hidden);
    fireEvent.click(
      screen.getByRole("button", {
        name: "More options for Parallel Computing",
      }),
    );
    expect(screen.getByRole("button", { name: "Unhide class" })).toBeTruthy();
  });
});
