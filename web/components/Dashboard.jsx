"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import CourseList from "@/components/CourseList";
import { apiRequest } from "@/lib/api";
import { clearToken } from "@/lib/auth";

/** Browser ko kisi aur URL par bhejta hai (tests isay fake se badalte hain). */
function goTo(url) {
  window.location.assign(url);
}

/** Google connection ka hissa: connect, reconnect ya connected email (UC-03, FR-002). */
function GoogleSection({ google, onConnect, connecting }) {
  if (google.status === "active") {
    return <p>Google Classroom connected as {google.email}.</p>;
  }
  const reauth = google.status === "reauth_required";
  return (
    <div className="stack">
      <p role={reauth ? "alert" : undefined}>
        {reauth
          ? "EDNOVA lost access to your Google account. Please reconnect to keep your courses up to date."
          : "Connect Google Classroom to import your courses."}
      </p>
      <button type="button" onClick={onConnect} disabled={connecting}>
        {connecting
          ? "Opening Google…"
          : reauth
            ? "Reconnect Google"
            : "Connect Google Classroom"}
      </button>
    </div>
  );
}

/**
 * Website dashboard (FR-023): user, Google connection aur courses (FR-005).
 * Session expire ho to onSignedOut() chalta hai (UC-02 1a).
 */
export default function Dashboard({ onSignedOut, redirect = goTo }) {
  const [state, setState] = useState({ status: "loading" });
  const [connecting, setConnecting] = useState(false);
  const [actionError, setActionError] = useState(null);

  /** User, settings aur courses ek saath laata hai. */
  const load = useCallback(async () => {
    try {
      const [user, settings, courses] = await Promise.all([
        apiRequest("/api/auth/me"),
        apiRequest("/api/settings"),
        apiRequest("/api/courses"),
      ]);
      setState({
        status: "ready",
        user,
        google: settings.google,
        courses: courses.courses,
      });
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setState({ status: "error", message: err.message });
    }
  }, [onSignedOut]);

  useEffect(() => {
    load();
  }, [load]);

  /** API-03 se consent URL lekar browser ko Google par bhejta hai. */
  async function connectGoogle() {
    setConnecting(true);
    setActionError(null);
    try {
      const { url } = await apiRequest("/api/google/connect");
      redirect(url);
    } catch (err) {
      setActionError(err.message);
      setConnecting(false);
    }
  }

  /** Session token mita kar sign in page par bhejta hai. */
  function signOut() {
    clearToken();
    onSignedOut();
  }

  if (state.status === "loading")
    return <p role="status">Loading your dashboard…</p>;
  if (state.status === "error") {
    return (
      <div className="stack">
        <p role="alert">{state.message}</p>
        <button type="button" onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="stack">
      <header className="row spread">
        <h1>Welcome, {state.user.name}</h1>
        <nav className="row">
          <Link href="/settings">Settings</Link>
          <button type="button" className="secondary" onClick={signOut}>
            Sign out
          </button>
        </nav>
      </header>

      <section className="card stack" aria-labelledby="google-heading">
        <h2 id="google-heading">Google Classroom</h2>
        <GoogleSection
          google={state.google}
          onConnect={connectGoogle}
          connecting={connecting}
        />
        {actionError && <p role="alert">{actionError}</p>}
      </section>

      <section className="stack" aria-labelledby="courses-heading">
        <h2 id="courses-heading">Your courses</h2>
        <CourseList
          courses={state.courses}
          emptyMessage={
            state.google.status === "not_connected"
              ? "No courses yet. Connect Google Classroom to import them."
              : "No active Google Classroom courses were found for this account."
          }
        />
      </section>
    </div>
  );
}
