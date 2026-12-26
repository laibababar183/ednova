import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { openWebsiteSignIn } from "./App";
import { EXPIRED_MESSAGE, NETWORK_MESSAGE } from "./api";
import { PREFS_KEY, updatePrefs } from "./preferences";
import { SESSION_KEY, saveSession } from "./session";
import { installFakeChrome } from "./test-utils/fakeChrome";
import { mockFetch } from "./test-utils/fetchMock";

const USER = { id: "u1", name: "Ali", email: "student1@example.com" };
const AUTH = { access_token: "ednova-jwt", expires_in: 3600, user: USER };
const SIGNED_IN_ROUTES = {
  "GET /api/auth/me": { body: USER },
  "GET /api/courses": { body: { courses: [] } },
  "GET /api/settings": { body: { google: { status: "active" } } },
};

let chrome;
beforeEach(() => {
  chrome = installFakeChrome();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("App popup (FR-027, UC-02 1a, FT-12)", () => {
  it("asks to sign in on the website when there is no session", async () => {
    const { calls } = mockFetch({});
    const openSignIn = vi.fn();
    render(<App openSignIn={openSignIn} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in with EDNOVA" }),
    );
    expect(openSignIn).toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("opens the website's extension connect page in a new tab", () => {
    openWebsiteSignIn();
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "http://localhost:3000/extension/connect",
    });
  });

  it("checks the saved session with the backend and shows the user", async () => {
    await saveSession(AUTH);
    const { calls } = mockFetch(SIGNED_IN_ROUTES);
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    expect(screen.getByText("student1@example.com")).toBeTruthy();
    expect(calls[0].headers.Authorization).toBe("Bearer ednova-jwt");
  });

  it("updates when the background worker saves a session", async () => {
    mockFetch(SIGNED_IN_ROUTES);
    render(<App openSignIn={vi.fn()} />);
    await screen.findByRole("button", { name: "Sign in with EDNOVA" });
    await act(() => saveSession(AUTH));
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
  });

  it("returns to sign-in with a message when the backend rejects the session (FT-12)", async () => {
    await saveSession(AUTH);
    mockFetch({
      "GET /api/auth/me": {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    expect(await screen.findByText(EXPIRED_MESSAGE)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Sign in with EDNOVA" }),
    ).toBeTruthy();
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
  });

  it("treats a locally expired session as signed out without calling the backend", async () => {
    await saveSession(AUTH, Date.now() - 2 * 3600 * 1000);
    const { calls } = mockFetch({});
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("button", { name: "Sign in with EDNOVA" }),
    ).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("lets the user retry after a network error (API errors are recoverable)", async () => {
    await saveSession(AUTH);
    let online = false;
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/auth/me": () => (online ? { body: USER } : { throws: true }),
    });
    render(<App openSignIn={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      NETWORK_MESSAGE,
    );
    online = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
  });

  it("signs out of the extension only", async () => {
    await saveSession(AUTH);
    const { calls } = mockFetch(SIGNED_IN_ROUTES);
    render(<App openSignIn={vi.fn()} />);
    await screen.findByRole("heading", { name: "My Courses" });
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      await screen.findByRole("button", { name: "Sign in with EDNOVA" }),
    ).toBeTruthy();
    expect(chrome.data[SESSION_KEY]).toBeUndefined();
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("opens a course from the list and goes back", async () => {
    await saveSession(AUTH);
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses": {
        body: {
          courses: [
            {
              id: "c1",
              name: "Software Testing",
              sync_status: "success",
              material_count: 3,
            },
          ],
        },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Software Testing/ }),
    );
    expect(
      await screen.findByRole("heading", { name: "Software Testing" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("textbox", {
        name: "Ask a question about this course",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to courses" }));
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
  });

  it("leaves the open course when the session expires during chat (FT-12)", async () => {
    await saveSession(AUTH);
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses": {
        body: {
          courses: [
            {
              id: "c1",
              name: "Software Testing",
              sync_status: "success",
              material_count: 3,
            },
          ],
        },
      },
      "POST /api/courses/c1/chat": {
        status: 401,
        body: { error: "unauthorized", message: "x" },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Software Testing/ }),
    );
    const box = await screen.findByRole("textbox", {
      name: "Ask a question about this course",
    });
    fireEvent.change(box, { target: { value: "What is testing?" } });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(await screen.findByText(EXPIRED_MESSAGE)).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Software Testing" }),
    ).toBeNull();
  });

  it("FR-030: opens the user's default course directly and applies the saved theme", async () => {
    await saveSession(AUTH);
    await updatePrefs({
      theme: "dark",
      defaultCourse: { userId: "u1", courseId: "c1" },
    });
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses/c1": {
        body: { id: "c1", name: "Software Testing", sync_status: "success" },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "Software Testing" }),
    ).toBeTruthy();
    await vi.waitFor(() =>
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back to courses" }));
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    document.documentElement.removeAttribute("data-theme");
  });

  it("FR-030: forgets a default course that no longer exists", async () => {
    await saveSession(AUTH);
    await updatePrefs({ defaultCourse: { userId: "u1", courseId: "gone" } });
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses/gone": {
        status: 404,
        body: { error: "course_not_found", message: "Course not found." },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    expect(chrome.data[PREFS_KEY].defaultCourse).toBeNull();
  });

  it("Hide class: a default course hidden on the website opens the course list and the default is kept", async () => {
    await saveSession(AUTH);
    await updatePrefs({ defaultCourse: { userId: "u1", courseId: "c1" } });
    mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses/c1": {
        body: {
          id: "c1",
          name: "Software Testing",
          sync_status: "success",
          hidden: true,
        },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    expect(chrome.data[PREFS_KEY].defaultCourse).toEqual({
      userId: "u1",
      courseId: "c1",
    });
  });

  it("FR-030: ignores another user's default course", async () => {
    await saveSession(AUTH);
    await updatePrefs({ defaultCourse: { userId: "other", courseId: "c1" } });
    const { calls } = mockFetch(SIGNED_IN_ROUTES);
    render(<App openSignIn={vi.fn()} />);
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    expect(calls.some((c) => c.path === "/api/courses/c1")).toBe(false);
  });

  it("FR-030: Settings changes the theme right away and returns home", async () => {
    await saveSession(AUTH);
    mockFetch(SIGNED_IN_ROUTES);
    render(<App openSignIn={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(
      await screen.findByRole("heading", { name: "Settings" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Theme" }), {
      target: { value: "light" },
    });
    await vi.waitFor(() =>
      expect(document.documentElement.getAttribute("data-theme")).toBe("light"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      await screen.findByRole("heading", { name: "My Courses" }),
    ).toBeTruthy();
    document.documentElement.removeAttribute("data-theme");
  });

  it("IT-03: popup -> course list -> course chat -> answer with sources, only for the selected course", async () => {
    await saveSession(AUTH);
    const { calls } = mockFetch({
      ...SIGNED_IN_ROUTES,
      "GET /api/courses": {
        body: {
          courses: [
            {
              id: "c1",
              name: "Software Testing",
              sync_status: "success",
              material_count: 3,
            },
            {
              id: "c2",
              name: "Parallel and Distributed Computing",
              sync_status: "success",
              material_count: 8,
            },
          ],
        },
      },
      "POST /api/courses/c2/chat": {
        body: {
          session_id: "s1",
          status: "answered",
          answer: "MPI processes ke beech messages bhejne ka standard hai [1].",
          sources: [
            {
              index: 1,
              title: "MPI_Distributed_Programming.pptx",
              source_type: "material",
              source_id: "m1",
              link: "https://drive.google.com/file/d/m1/view",
              snippet: "MPI",
              score: 0.51,
              cited: true,
            },
          ],
          question_message_id: "q1",
          answer_message_id: "a1",
          sync_status: "success",
          last_synced_at: null,
        },
      },
    });
    render(<App openSignIn={vi.fn()} />);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /Parallel and Distributed Computing/,
      }),
    );
    fireEvent.change(
      await screen.findByRole("textbox", {
        name: "Ask a question about this course",
      }),
      {
        target: { value: "Mpi kia hota" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));

    expect(
      await screen.findByText(
        "MPI processes ke beech messages bhejne ka standard hai [1].",
      ),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "MPI_Distributed_Programming.pptx" })
        .getAttribute("href"),
    ).toBe("https://drive.google.com/file/d/m1/view");
    const chatCalls = calls.filter((c) => c.path.endsWith("/chat"));
    expect(chatCalls.map((c) => c.path)).toEqual(["/api/courses/c2/chat"]);
    expect(chatCalls[0].headers.Authorization).toBe("Bearer ednova-jwt");
    // NFR-04/BR-01: extension storage mein sirf EDNOVA session aur chat ID; koi Google token nahi
    expect(Object.keys(chrome.data).sort()).toEqual([
      "ednova_chats",
      SESSION_KEY,
    ]);
    expect(JSON.stringify(chrome.data)).not.toMatch(
      /google|refresh_token|ya29\./i,
    );
  });
});
