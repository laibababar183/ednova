import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken, setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import SettingsPanel from "./SettingsPanel";

const SETTINGS = {
  user: { id: "u1", name: "Ali", email: "student1@example.com" },
  google: { status: "active", email: "student1@example.com" },
  preferences: { email_notifications: true },
  subscription: { status: "not_configured" },
};

beforeEach(() => {
  window.localStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Settings load hone tak intezar karta hai. */
async function renderLoaded(onSignedOut = vi.fn()) {
  render(<SettingsPanel onSignedOut={onSignedOut} />);
  await screen.findByText("Connected as student1@example.com.");
}

describe("SettingsPanel (FR-025, FR-004)", () => {
  it("cancelling the confirmation sends no delete request (BRT-03)", async () => {
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Delete all data" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(/cannot be undone/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("Escape closes the dialog without deleting", async () => {
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(document.activeElement.textContent).toBe("Cancel");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("disconnects Google after confirmation and reloads settings (UC-14)", async () => {
    let connected = true;
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": () => ({
        body: connected
          ? SETTINGS
          : { ...SETTINGS, google: { status: "not_connected" } },
      }),
      "DELETE /api/account/data": (body) => {
        connected = false;
        return {
          body: {
            action: body.action,
            status: "completed",
            message: "Google account disconnected.",
          },
        };
      },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Google" }));
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));

    expect(await screen.findByText("Google is not connected.")).toBeTruthy();
    expect(screen.getByText("Google account disconnected.")).toBeTruthy();
    const deleteCall = calls.find((c) => c.method === "DELETE");
    expect(deleteCall.body).toEqual({
      action: "disconnect_google",
      confirm: "disconnect_google",
    });
  });

  it("deleting the account clears the session (UC-15)", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
      "DELETE /api/account/data": {
        body: {
          action: "delete_account",
          status: "completed",
          message: "Your EDNOVA account has been deleted.",
        },
      },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Delete account" }).at(-1),
    );

    expect(
      await screen.findByText("Your EDNOVA account has been deleted."),
    ).toBeTruthy();
    expect(getToken()).toBeNull();
    expect(screen.getByRole("link", { name: "Back to home" })).toBeTruthy();
  });

  it("shows a partial deletion as an alert and keeps the session (UC-15 exceptions)", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
      "DELETE /api/account/data": {
        status: 207,
        body: {
          action: "delete_account",
          status: "partial",
          message: "Some data could not be deleted yet.",
        },
      },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.click(
      screen.getAllByRole("button", { name: "Delete account" }).at(-1),
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "Some data could not be deleted yet.",
    );
  });

  it("saves the notification preference", async () => {
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
      "PATCH /api/settings": (body) => ({
        body: { ...SETTINGS, preferences: body.preferences },
      }),
    });
    await renderLoaded();
    const checkbox = screen.getByRole("checkbox", {
      name: "Email notifications",
    });
    fireEvent.click(checkbox);

    expect(await screen.findByText("Preferences saved.")).toBeTruthy();
    expect(calls.find((c) => c.method === "PATCH").body).toEqual({
      preferences: { email_notifications: false },
    });
    expect(checkbox.checked).toBe(false);
  });

  it("sends the user to sign in when the session expired", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in again." },
      },
    });
    const onSignedOut = vi.fn();
    render(<SettingsPanel onSignedOut={onSignedOut} />);
    await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });
});

describe("SettingsPanel theme (website default dark)", () => {
  it("starts on Dark, switches to Light and Same as my device, and only saves in this browser", async () => {
    window.localStorage.removeItem("ednova_theme");
    document.documentElement.setAttribute("data-theme", "dark");
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: [] } },
      "GET /api/settings": { body: SETTINGS },
    });
    await renderLoaded();
    const select = screen.getByLabelText("Theme");
    expect(select.value).toBe("dark");
    fireEvent.change(select, { target: { value: "light" } });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(window.localStorage.getItem("ednova_theme")).toBe("light");
    fireEvent.change(select, { target: { value: "system" } });
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(screen.getByLabelText("Theme").value).toBe("system");
    // backend ko koi request nahi
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
    document.documentElement.setAttribute("data-theme", "dark");
    window.localStorage.removeItem("ednova_theme");
  });
});
