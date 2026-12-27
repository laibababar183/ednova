import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "../api";
import { SYNC_LABELS, formatRelative, materialLabel } from "../format";
import { openWebsite } from "../links";
import { useSession } from "../session-context";
import ErrorNotice from "./ErrorNotice";

/** Google connection ki halat ka notice; connect/reconnect sirf website par hota hai (CON-03, UC-03). */
function GoogleNotice({ status, onOpenWebsite }) {
  if (status === "active") return null;
  const reauth = status === "reauth_required";
  return (
    <div
      className={reauth ? "notice error" : "notice"}
      role={reauth ? "alert" : "status"}
    >
      <p>
        {reauth
          ? "EDNOVA lost access to your Google account, so course content is not updating. Reconnect it on the website."
          : "Connect Google Classroom on the EDNOVA website to see your courses here."}
      </p>
      <button
        type="button"
        className="secondary"
        onClick={() => onOpenWebsite("/dashboard")}
      >
        Open EDNOVA website
      </button>
    </div>
  );
}

/** Ek course ki row: naam, section, sync status, aakhri kamyab update aur indexed materials (FR-012, FR-027). */
function CourseRow({ course, onOpen }) {
  const body = (
    <>
      <span className="course-initial" aria-hidden="true">
        {course.name.trim().charAt(0).toUpperCase()}
      </span>
      <span className="course-name">{course.name}</span>
      {course.section && (
        <span className="muted">Section {course.section}</span>
      )}
      <span className={`sync sync-${course.sync_status}`}>
        {SYNC_LABELS[course.sync_status] ?? course.sync_status}
        {course.last_synced_at && ` · ${formatRelative(course.last_synced_at)}`}
      </span>
      <span className="muted">{materialLabel(course.material_count ?? 0)}</span>
      {course.sync_status === "failed" && course.sync_error_message && (
        <span className="error-text">{course.sync_error_message}</span>
      )}
    </>
  );
  return (
    <li className="course-row">
      {onOpen ? (
        <button
          type="button"
          className="course-button"
          onClick={() => onOpen(course)}
        >
          {body}
        </button>
      ) : (
        <div className="course-button">{body}</div>
      )}
    </li>
  );
}

/**
 * "My Courses" (FR-027, Figure 4.17 scene 2): user ke courses, search, sync status aur materials ki ginti.
 * `onOpenCourse` diya ho to course par click se course khulta hai.
 */
export default function CourseList({
  onOpenCourse,
  onOpenWebsite = openWebsite,
}) {
  const { handleError } = useSession();
  const [state, setState] = useState({ status: "loading" });
  const [query, setQuery] = useState("");

  /** Courses aur Google connection ki halat ek saath laata hai. */
  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const [courses, settings] = await Promise.all([
        apiRequest("/api/courses"),
        apiRequest("/api/settings"),
      ]);
      setState({
        status: "ready",
        courses: courses.courses,
        google: settings.google.status,
      });
    } catch (err) {
      const message = handleError(err);
      if (message) setState({ status: "error", message });
    }
  }, [handleError]);

  useEffect(() => {
    load();
  }, [load]);

  const visible = useMemo(() => {
    if (state.status !== "ready") return [];
    const q = query.trim().toLowerCase();
    if (!q) return state.courses;
    return state.courses.filter((c) =>
      `${c.name} ${c.section ?? ""}`.toLowerCase().includes(q),
    );
  }, [state, query]);

  return (
    <section className="stack">
      <div className="row spread">
        <h1>My Courses</h1>
        <button
          type="button"
          className="link"
          onClick={load}
          disabled={state.status === "loading"}
        >
          Refresh
        </button>
      </div>
      {state.status === "loading" && (
        <p className="loading" role="status">
          Loading courses…
        </p>
      )}
      {state.status === "error" && (
        <ErrorNotice message={state.message} onRetry={load} />
      )}
      {state.status === "ready" && (
        <>
          <GoogleNotice status={state.google} onOpenWebsite={onOpenWebsite} />
          {state.courses.length > 0 && (
            <input
              type="search"
              aria-label="Search courses"
              placeholder="Search courses…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {state.courses.length === 0 && state.google === "active" && (
            <p className="muted">
              No courses found in your Google Classroom account.
            </p>
          )}
          {state.courses.length > 0 && visible.length === 0 && (
            <p className="muted">No courses match your search.</p>
          )}
          <ul className="course-list">
            {visible.map((course) => (
              <CourseRow
                key={course.id}
                course={course}
                onOpen={onOpenCourse}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
