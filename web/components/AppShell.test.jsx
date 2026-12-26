import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, setToken } from "@/lib/auth";
import { notifyCoursesChanged } from "@/lib/courseEvents";
import { mockFetch } from "@/test-utils/fetchMock";
import AppShell, { isAppPath } from "./AppShell";

// next/navigation ka fake: test ka path aur router.replace
const nav = { pathname: "/dashboard", replace: vi.fn() };
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
}));

const COURSES = [
  { id: "c1", name: "Parallel Computing", section: "BSCS-7A" },
  { id: "c2", name: "Pakistan Studies", section: null },
];

/** Shell ke API jawab: user aur courses. */
function routes() {
  return {
    "GET /api/auth/me": {
      body: { id: "u1", name: "Sara Khan", email: "sara@example.com" },
    },
    "GET /api/courses": { body: { courses: COURSES } },
  };
}

/** Shell render; `mobile` true ho to chhoti screen. */
async function renderShell({ path = "/dashboard", mobile = false } = {}) {
  nav.pathname = path;
  const calls = mockFetch(routes()).calls;
  render(
    <AppShell isMobile={() => mobile}>
      <main>
        <h1>Page content</h1>
      </main>
    </AppShell>,
  );
  return calls;
}

const sidebar = () => screen.getByRole("navigation", { name: "Main" });

beforeEach(() => {
  window.localStorage.clear();
  nav.replace = vi.fn();
  setToken("jwt-abc");
});
afterEach(() => cleanup());

describe("AppShell top bar and sidebar (design system app shell)", () => {
  it("shows Home, the enrolled courses, Settings and Sign out, and nothing that is not built", async () => {
    const calls = await renderShell({ path: "/courses/c1" });
    await screen.findByText("Parallel Computing");
    const nav = sidebar();
    const links = within(nav)
      .getAllByRole("link")
      .map((a) => [a.getAttribute("title"), a.getAttribute("href")]);
    expect(links).toEqual([
      ["Home", "/dashboard"],
      ["Parallel Computing", "/courses/c1"],
      ["Pakistan Studies", "/courses/c2"],
      ["Performance", "/performance"], // M-08 page ban chuka hai
      ["Settings", "/settings"],
    ]);
    // course: rang ka gol icon (pehla harf), naam aur section
    const course = within(nav).getByRole("link", {
      name: /Parallel Computing/,
    });
    expect(course.querySelector(".side-course-dot").textContent).toBe("P");
    expect(within(course).getByText("BSCS-7A")).toBeTruthy();
    expect(within(nav).getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(within(nav).getByText("Enrolled")).toBeTruthy();
    // aaj ka course highlight
    expect(
      within(nav)
        .getByRole("link", { name: /Parallel Computing/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(within(nav).queryByText(/Meetings|Notes/)).toBeNull();
    expect(calls.map((c) => c.path).sort()).toEqual([
      "/api/auth/me",
      "/api/courses",
    ]);
    expect(calls[0].headers.Authorization).toBe("Bearer jwt-abc");
  });

  it("has a top bar with the EDNOVA logo, a skip link and an avatar menu with Settings and Sign out", async () => {
    await renderShell();
    expect(screen.getByRole("link", { name: "EDNOVA home" })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Skip to content" })
        .getAttribute("href"),
    ).toBe("#main-content");
    const avatar = await screen.findByRole("button", {
      name: "Account: Sara Khan",
    });
    expect(avatar.textContent).toBe("S");
    fireEvent.click(avatar);
    const menu = screen.getByRole("group", { name: "Account" });
    expect(within(menu).getByText("sara@example.com")).toBeTruthy();
    expect(
      within(menu).getByRole("link", { name: "Settings" }).getAttribute("href"),
    ).toBe("/settings");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Account" })).toBeNull();
    expect(document.activeElement).toBe(avatar);
  });

  it("signs out by clearing the session and going to sign in", async () => {
    await renderShell();
    await screen.findByText("Parallel Computing");
    fireEvent.click(
      within(sidebar()).getByRole("button", { name: "Sign out" }),
    );
    expect(getToken()).toBeNull();
    expect(nav.replace).toHaveBeenCalledWith("/login");
  });

  it("on desktop the hamburger shrinks the sidebar to icons and remembers it", async () => {
    await renderShell();
    const menu = screen.getByRole("button", { name: "Main menu" });
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(menu);
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".app-shell").className).toMatch(/collapsed/);
    expect(window.localStorage.getItem("ednova_sidebar_collapsed")).toBe("1");
    // icon-only links ka naam title se bhi milta hai
    expect(
      within(sidebar())
        .getByRole("link", { name: /Home/ })
        .getAttribute("title"),
    ).toBe("Home");
  });

  it("on mobile the sidebar opens as an overlay, Escape or the scrim close it, and focus comes back", async () => {
    await renderShell({ mobile: true });
    await screen.findByText("Parallel Computing");
    const menu = screen.getByRole("button", { name: "Main menu" });
    expect(menu.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(menu);
    const shell = document.querySelector(".app-shell");
    expect(shell.className).toMatch(/drawer-open/);
    expect(menu.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() =>
      expect(document.activeElement.textContent).toBe("Home"),
    );
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    expect(shell.className).not.toMatch(/drawer-open/);
    await waitFor(() => expect(document.activeElement).toBe(menu));

    fireEvent.click(menu);
    act(() => {
      document.querySelector(".app-scrim").click();
    });
    expect(shell.className).not.toMatch(/drawer-open/);
  });

  it("shows only the top bar on sign-in pages or without a session", async () => {
    await renderShell({ path: "/login" });
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Main menu" })).toBeNull();
    expect(screen.getByText("Page content")).toBeTruthy();
    cleanup();

    window.localStorage.clear();
    const calls = await renderShell({ path: "/dashboard" });
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("knows which pages are part of the signed-in app", () => {
    expect(isAppPath("/dashboard")).toBe(true);
    expect(isAppPath("/courses/c1")).toBe(true);
    expect(isAppPath("/settings")).toBe(true);
    expect(isAppPath("/performance")).toBe(true);
    expect(isAppPath("/login")).toBe(false);
    expect(isAppPath("/extension/connect")).toBe(false);
    expect(isAppPath("/dashboarding")).toBe(false);
  });

  it("reloads the sidebar courses when a class is hidden or shown (hidden classes are not listed)", async () => {
    await renderShell();
    await within(sidebar()).findByText("Pakistan Studies");
    // Backend ki default list ab hidden class nahi deti
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [COURSES[0]] } },
    });
    act(() => notifyCoursesChanged());
    await waitFor(() =>
      expect(within(sidebar()).queryByText("Pakistan Studies")).toBeNull(),
    );
    expect(within(sidebar()).getByText("Parallel Computing")).toBeTruthy();
    expect(calls.map((c) => c.path)).toEqual(["/api/courses"]);
  });
});
