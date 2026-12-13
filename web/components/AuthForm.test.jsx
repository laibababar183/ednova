import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import AuthForm from "./AuthForm";

const SESSION = {
  access_token: "jwt-abc",
  token_type: "bearer",
  expires_in: 3600,
  user: { id: "u1", name: "Ali", email: "student1@example.com" },
};

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Form ke fields bhar kar submit karta hai. */
function fillAndSubmit({ name, email, password }, buttonName) {
  if (name !== undefined)
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: name },
    });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: email },
  });
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: password },
  });
  fireEvent.click(screen.getByRole("button", { name: buttonName }));
}

describe("AuthForm register (UC-01)", () => {
  it("creates the account, saves the session and calls onSuccess", async () => {
    const { calls } = mockFetch({
      "POST /api/auth/register": { status: 201, body: SESSION },
    });
    const onSuccess = vi.fn();
    render(<AuthForm mode="register" onSuccess={onSuccess} />);
    fillAndSubmit(
      { name: "Ali", email: "student1@example.com", password: "Str0ng-pass!" },
      "Create account",
    );

    await vi.waitFor(() =>
      expect(onSuccess).toHaveBeenCalledWith(SESSION.user),
    );
    expect(getToken()).toBe("jwt-abc");
    expect(calls[0].body).toEqual({
      name: "Ali",
      email: "student1@example.com",
      password: "Str0ng-pass!",
    });
  });

  it("shows field errors from the backend (UT-02)", async () => {
    mockFetch({
      "POST /api/auth/register": {
        status: 400,
        body: {
          error: "validation_error",
          message: "Please check the highlighted fields.",
          fields: [
            { field: "email", message: "value is not a valid email address" },
          ],
        },
      },
    });
    render(<AuthForm mode="register" onSuccess={vi.fn()} />);
    fillAndSubmit(
      { name: "Ali", email: "student.example.com", password: "Str0ng-pass!" },
      "Create account",
    );

    expect(
      await screen.findByText("value is not a valid email address"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Email").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(getToken()).toBeNull();
  });

  it("offers sign in when the email is already registered", async () => {
    mockFetch({
      "POST /api/auth/register": {
        status: 409,
        body: {
          error: "email_taken",
          message:
            "An account with this email already exists. Please sign in instead.",
        },
      },
    });
    render(<AuthForm mode="register" onSuccess={vi.fn()} />);
    fillAndSubmit(
      { name: "Ali", email: "student1@example.com", password: "Str0ng-pass!" },
      "Create account",
    );

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Go to sign in" }).getAttribute("href"),
    ).toBe("/login");
  });
});

describe("AuthForm sign in (UC-02)", () => {
  it("sends only email and password", async () => {
    const { calls } = mockFetch({ "POST /api/auth/login": { body: SESSION } });
    const onSuccess = vi.fn();
    render(<AuthForm mode="login" onSuccess={onSuccess} />);
    expect(screen.queryByLabelText("Name")).toBeNull();
    fillAndSubmit(
      { email: "student1@example.com", password: "Str0ng-pass!" },
      "Sign in",
    );

    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalled());
    expect(calls[0].body).toEqual({
      email: "student1@example.com",
      password: "Str0ng-pass!",
    });
  });

  it("shows the generic invalid-credentials message", async () => {
    mockFetch({
      "POST /api/auth/login": {
        status: 401,
        body: {
          error: "invalid_credentials",
          message: "Incorrect email or password.",
        },
      },
    });
    render(<AuthForm mode="login" onSuccess={vi.fn()} />);
    fillAndSubmit(
      { email: "student1@example.com", password: "nope" },
      "Sign in",
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Incorrect email or password.",
    );
  });

  it("links Google sign-in to the backend start endpoint", () => {
    render(<AuthForm mode="login" onSuccess={vi.fn()} />);
    expect(
      screen
        .getByRole("link", { name: "Sign in with Google" })
        .getAttribute("href"),
    ).toBe("http://localhost:8000/api/auth/google/start");
  });
});
