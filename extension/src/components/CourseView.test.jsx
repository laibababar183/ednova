import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSession } from "../session";
import { SessionContext } from "../session-context";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import CourseView from "./CourseView";

const USER = { id: "u1", name: "Ali", email: "a@example.com" };
const COURSE = {
  id: "c1",
  name: "Software Testing",
  sync_status: "success",
  last_synced_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
};

beforeEach(async () => {
  installFakeChrome();
  await saveSession({ access_token: "t", expires_in: 3600, user: USER });
  mockFetch({});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CourseView (FR-005, FR-027, UC-04 assumption)", () => {
  it("shows the course, its last sync, chat, and navigation", async () => {
    const onBack = vi.fn();
    const onOpenWebsite = vi.fn();
    render(
      <SessionContext.Provider
        value={{ user: USER, signOut: vi.fn(), handleError: (e) => e.message }}
      >
        <CourseView
          course={COURSE}
          onBack={onBack}
          onOpenWebsite={onOpenWebsite}
        />
      </SessionContext.Provider>,
    );
    expect(
      screen.getByRole("heading", { name: "Software Testing" }),
    ).toBeTruthy();
    expect(screen.getByText("Up to date · updated 3 h ago")).toBeTruthy();
    expect(
      await screen.findByRole("textbox", {
        name: "Ask a question about this course",
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Open on website/ }));
    expect(onOpenWebsite).toHaveBeenCalledWith("/courses/c1");
    fireEvent.click(screen.getByRole("button", { name: "Back to courses" }));
    expect(onBack).toHaveBeenCalled();
  });
});
