import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PREFS_KEY, updatePrefs } from "../preferences";
import { saveSession } from "../session";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import { TEST_USER, renderWithSession } from "../test-utils/renderWithSession";
import SettingsView from "./SettingsView";

const COURSES = {
  courses: [
    { id: "c1", name: "Software Testing", sync_status: "success" },
    {
      id: "c2",
      name: "Parallel and Distributed Computing",
      sync_status: "success",
    },
  ],
};

let chrome;
beforeEach(async () => {
  chrome = installFakeChrome();
  await saveSession({ access_token: "t", expires_in: 3600, user: TEST_USER });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SettingsView (FR-030)", () => {
  it("saves the default course, theme and notification preference", async () => {
    mockFetch({ "GET /api/courses": { body: COURSES } });
    renderWithSession(<SettingsView onBack={vi.fn()} />);
    const course = await screen.findByRole("combobox", {
      name: "Default course",
    });
    await waitFor(() => expect(course.disabled).toBe(false));

    fireEvent.change(course, { target: { value: "c2" } });
    await screen.findByText("Saved");
    fireEvent.change(screen.getByRole("combobox", { name: "Theme" }), {
      target: { value: "dark" },
    });
    const notify = screen.getByRole("checkbox", {
      name: "Notify me when meeting notes are ready",
    });
    expect(notify.checked).toBe(true);
    fireEvent.click(notify);

    await waitFor(() =>
      expect(chrome.data[PREFS_KEY]).toEqual({
        theme: "dark",
        notifyMeetingNotes: false,
        defaultCourse: { userId: "u1", courseId: "c2" },
      }),
    );
    expect(screen.getByRole("combobox", { name: "Theme" }).value).toBe("dark");
  });

  it("shows saved preferences and can clear the default course", async () => {
    await updatePrefs({
      theme: "light",
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
    mockFetch({ "GET /api/courses": { body: COURSES } });
    renderWithSession(<SettingsView onBack={vi.fn()} />);
    const course = await screen.findByRole("combobox", {
      name: "Default course",
    });
    await waitFor(() => expect(course.value).toBe("c1"));
    expect(screen.getByRole("combobox", { name: "Theme" }).value).toBe("light");
    fireEvent.change(course, { target: { value: "" } });
    await waitFor(() =>
      expect(chrome.data[PREFS_KEY].defaultCourse).toBeNull(),
    );
  });

  it("does not show another user's default course", async () => {
    await updatePrefs({
      defaultCourse: { userId: "someone-else", courseId: "c1" },
    });
    mockFetch({ "GET /api/courses": { body: COURSES } });
    renderWithSession(<SettingsView onBack={vi.fn()} />);
    const course = await screen.findByRole("combobox", {
      name: "Default course",
    });
    await waitFor(() => expect(course.disabled).toBe(false));
    expect(course.value).toBe("");
  });

  it("keeps theme settings usable when courses cannot load, and goes back", async () => {
    mockFetch({ "GET /api/courses": { throws: true } });
    const onBack = vi.fn();
    renderWithSession(<SettingsView onBack={onBack} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Cannot reach EDNOVA",
    );
    expect(
      screen.getByRole("combobox", { name: "Default course" }).disabled,
    ).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Theme" }), {
      target: { value: "dark" },
    });
    await waitFor(() => expect(chrome.data[PREFS_KEY].theme).toBe("dark"));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });
});
