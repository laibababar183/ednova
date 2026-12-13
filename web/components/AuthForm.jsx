"use client";

import Link from "next/link";
import { useState } from "react";
import { apiRequest, googleSignInUrl } from "@/lib/api";
import { setToken } from "@/lib/auth";

/** Label, input aur us field ka error ek saath; screen readers ke liye jura hua (NFR-12). */
function Field({ label, name, error, hint, ...inputProps }) {
  const errorId = `${name}-error`;
  const hintId = `${name}-hint`;
  const describedBy = [hint ? hintId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        aria-invalid={error ? "true" : undefined}
        aria-describedby={describedBy || undefined}
        {...inputProps}
      />
      {hint && (
        <small id={hintId} className="hint">
          {hint}
        </small>
      )}
      {error && (
        <small id={errorId} className="field-error">
          {error}
        </small>
      )}
    </div>
  );
}

/**
 * Register ya sign-in form (FR-001, UC-01, UC-02). Kamyabi par session token save karke onSuccess(user) chalata hai.
 * mode: "register" | "login"
 */
export default function AuthForm({ mode, onSuccess }) {
  const isRegister = mode === "register";
  const [values, setValues] = useState({ name: "", email: "", password: "" });
  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  /** Input badalne par form ki value update karta hai. */
  function update(event) {
    const { name, value } = event.target;
    setValues((current) => ({ ...current, [name]: value }));
  }

  /** Form submit: backend ko bhejta hai, field errors ya generic error dikhata hai. */
  async function submit(event) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setFieldErrors({});
    const body = isRegister
      ? values
      : { email: values.email, password: values.password };
    try {
      const data = await apiRequest(
        isRegister ? "/api/auth/register" : "/api/auth/login",
        {
          method: "POST",
          body,
          auth: false,
        },
      );
      setToken(data.access_token);
      onSuccess(data.user);
    } catch (err) {
      setFieldErrors(
        Object.fromEntries((err.fields || []).map((f) => [f.field, f.message])),
      );
      setError({ message: err.message, code: err.code });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="stack">
      {isRegister && (
        <Field
          label="Name"
          name="name"
          autoComplete="name"
          value={values.name}
          onChange={update}
          error={fieldErrors.name}
          required
        />
      )}
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        value={values.email}
        onChange={update}
        error={fieldErrors.email}
        required
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete={isRegister ? "new-password" : "current-password"}
        hint={isRegister ? "At least 8 characters." : undefined}
        value={values.password}
        onChange={update}
        error={fieldErrors.password}
        required
      />

      {error && (
        <p role="alert" className="alert">
          {error.message}{" "}
          {error.code === "email_taken" && (
            <Link href="/login">Go to sign in</Link>
          )}
        </p>
      )}

      <button type="submit" disabled={submitting}>
        {submitting
          ? "Please wait…"
          : isRegister
            ? "Create account"
            : "Sign in"}
      </button>
      <a className="button secondary" href={googleSignInUrl()}>
        {isRegister ? "Sign up with Google" : "Sign in with Google"}
      </a>
    </form>
  );
}
