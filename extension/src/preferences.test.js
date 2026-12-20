import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PREFS,
  PREFS_KEY,
  applyTheme,
  defaultCourseFor,
  getPrefs,
  normalizePrefs,
  updatePrefs,
} from "./preferences";
import { clearSession, saveSession } from "./session";
import { installFakeChrome } from "./test-utils/fakeChrome";

let chrome;
beforeEach(() => {
  chrome = installFakeChrome();
  document.documentElement.removeAttribute("data-theme");
});

describe("preferences (FR-030)", () => {
  it("starts from defaults", async () => {
    expect(await getPrefs()).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS).toEqual({
      theme: "system",
      notifyMeetingNotes: true,
      defaultCourse: null,
    });
  });

  it("saves changes and keeps the rest", async () => {
    await updatePrefs({ theme: "dark" });
    const prefs = await updatePrefs({
      notifyMeetingNotes: false,
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
    expect(prefs).toEqual({
      theme: "dark",
      notifyMeetingNotes: false,
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
    expect(chrome.data[PREFS_KEY]).toEqual(prefs);
    expect(await getPrefs()).toEqual(prefs);
  });

  it("does not lose changes made quickly one after another", async () => {
    await Promise.all([
      updatePrefs({ theme: "dark" }),
      updatePrefs({ notifyMeetingNotes: false }),
      updatePrefs({ defaultCourse: { userId: "u1", courseId: "c1" } }),
    ]);
    expect(await getPrefs()).toEqual({
      theme: "dark",
      notifyMeetingNotes: false,
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
  });

  it("ignores invalid or tampered values", () => {
    expect(
      normalizePrefs({
        theme: "neon",
        notifyMeetingNotes: "yes",
        defaultCourse: { courseId: 5 },
      }),
    ).toEqual(DEFAULT_PREFS);
    expect(normalizePrefs("junk")).toEqual(DEFAULT_PREFS);
    expect(
      normalizePrefs({
        defaultCourse: { userId: "u1", courseId: "c1", token: "x" },
      }).defaultCourse,
    ).toEqual({
      userId: "u1",
      courseId: "c1",
    });
  });

  it("gives the default course only to the user who chose it", () => {
    const prefs = normalizePrefs({
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
    expect(defaultCourseFor(prefs, "u1")).toBe("c1");
    expect(defaultCourseFor(prefs, "u2")).toBeNull();
  });

  it("survives sign out (persist on later openings)", async () => {
    await saveSession({
      access_token: "t",
      expires_in: 60,
      user: { id: "u1", name: "A", email: "a@example.com" },
    });
    await updatePrefs({ theme: "light" });
    await clearSession();
    expect((await getPrefs()).theme).toBe("light");
  });

  it("applies the theme to the page", () => {
    applyTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    applyTheme("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    applyTheme("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });
});
