import { render } from "@testing-library/react";
import { vi } from "vitest";
import { SessionContext } from "../session-context";

export const TEST_USER = { id: "u1", name: "Ali", email: "a@example.com" };

/** Signed-in popup ke context ke saath render (handleError default: message wapas). */
export function renderWithSession(
  ui,
  { handleError = (err) => err.message, user = TEST_USER } = {},
) {
  return render(
    <SessionContext.Provider value={{ user, signOut: vi.fn(), handleError }}>
      {ui}
    </SessionContext.Provider>,
  );
}
