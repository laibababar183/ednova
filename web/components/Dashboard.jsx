"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import CourseList from "@/components/CourseList";
import { apiRequest } from "@/lib/api";
import { clearToken } from "@/lib/auth";

// FR-012: course pending/syncing ho to itne waqfe se status refresh; zyada se zyada itni dafa (5 minute)
const POLL_INTERVAL_MS = 10000;
const MAX_POLLS = 30;

/** Kya koi course abhi update ho raha hai ya pehli sync ka intezar hai? */
function anyUpdating(courses) {
  return courses.some(
    (c) => c.sync_status === "pending" || c.sync_status === "syncing",
  );
}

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
 * Website dashboard (FR-023): user, Google connection aur courses (FR-005) un ke sync status ke saath (FR-012).
 * Session expire ho to onSignedOut() chalta hai (UC-02 1a).
 * `pollInterval` aur `maxPolls` sirf tests ke liye badle jate hain.
 */
export default function Dashboard({
  onSignedOut,
  redirect = goTo,
  pollInterval = POLL_INTERVAL_MS,
  maxPolls = MAX_POLLS,
}) {
  const [state, setState] = useState({ status: "loading" });
  const [connecting, setConnecting] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [notices, setNotices] = useState({});
  const polls = useRef(0);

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

  /** Sirf course list dobara laata hai (status refresh ke liye). */
  const refreshCourses = useCallback(async () => {
    try {
      const { courses } = await apiRequest("/api/courses");
      setState((prev) =>
        prev.status === "ready" ? { ...prev, courses } : prev,
      );
    } catch (err) {
      if (err.status === 401) onSignedOut();
    }
  }, [onSignedOut]);

  // FR-012: jab tak koi course update ho raha ho, thore thore waqfe se status refresh (had ke saath)
  const updating =
    state.status === "ready" &&
    state.google.status === "active" &&
    anyUpdating(state.courses);
  useEffect(() => {
    if (!updating || polls.current >= maxPolls) return undefined;
    const timer = setTimeout(() => {
      polls.current += 1;
      refreshCourses();
    }, pollInterval);
    return () => clearTimeout(timer);
  }, [updating, state, refreshCourses, pollInterval, maxPolls]);

  /** "Sync now": backend ko course update karne ko kehta hai, phir status refresh karta hai. */
  async function syncCourse(courseId) {
    setNotices((prev) => ({ ...prev, [courseId]: { busy: true } }));
    try {
      const result = await apiRequest(`/api/courses/${courseId}/sync`, {
        method: "POST",
      });
      setNotices((prev) => ({ ...prev, [courseId]: { text: result.message } }));
      polls.current = 0;
      await refreshCourses();
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setNotices((prev) => ({
        ...prev,
        [courseId]: { text: err.message, error: true },
      }));
    }
  }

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
    return (
      <p className="loading" role="status">
        Loading your dashboard…
      </p>
    );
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
      <header className="row spread page-header">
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
          onSync={state.google.status === "active" ? syncCourse : undefined}
          notices={notices}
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
