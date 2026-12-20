import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Header from "./Header";

afterEach(() => cleanup());

const USER = {
  id: "u1",
  name: "Ali",
  email: "a.very.long.student.email.address@example.com",
};

describe("Header", () => {
  it("keeps Settings and Sign out together and puts the email on its own line", () => {
    const onSignOut = vi.fn();
    const onOpenSettings = vi.fn();
    const { container } = render(
      <Header
        user={USER}
        onSignOut={onSignOut}
        onOpenSettings={onOpenSettings}
      />,
    );
    const actions = screen.getByRole("navigation", { name: "Account" });
    expect(
      within(actions)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Settings", "Sign out"]);
    const email = container.querySelector(".header-email");
    expect(email.textContent).toBe(USER.email);
    expect(email.getAttribute("title")).toBe(USER.email);
    expect(actions.contains(email)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(onOpenSettings).toHaveBeenCalled();
    expect(onSignOut).toHaveBeenCalled();
  });

  it("hides Settings when it is not offered and shows only the brand when signed out", () => {
    const { rerender, container } = render(
      <Header user={USER} onSignOut={vi.fn()} onOpenSettings={null} />,
    );
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    rerender(<Header user={null} onSignOut={vi.fn()} />);
    expect(screen.getByText("EDNOVA")).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(container.querySelector(".header-email")).toBeNull();
  });
});
