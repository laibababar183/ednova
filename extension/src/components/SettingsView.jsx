import { useEffect, useState } from "react";
import { apiRequest } from "../api";
import { defaultCourseFor, getPrefs, updatePrefs } from "../preferences";
import { useSession } from "../session-context";

const THEME_LABELS = { system: "Same as system", light: "Light", dark: "Dark" };

/**
 * Extension preferences (FR-030, Figure 4.17): default course, notification preference aur theme. Har
 * tabdeeli foran chrome.storage.local mein save hoti hai aur agli dafa popup khulne par lagoo hoti hai.
 */
export default function SettingsView({ onBack }) {
  const { user, handleError } = useSession();
  const [prefs, setPrefs] = useState(null);
  const [courses, setCourses] = useState(null);
  const [coursesError, setCoursesError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    /** Preferences aur (default course ke chunao ke liye) courses ki list. */
    async function load() {
      const current = await getPrefs();
      if (active) setPrefs(current);
      try {
        const data = await apiRequest("/api/courses");
        if (active) setCourses(data.courses);
      } catch (err) {
        const text = handleError(err);
        if (active && text) setCoursesError(text);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [handleError]);

  /** Ek preference save karta hai aur "Saved" dikhata hai. */
  async function save(changes) {
    setPrefs(await updatePrefs(changes));
    setSaved(true);
  }

  if (!prefs)
    return (
      <p className="loading" role="status">
        Loading settings…
      </p>
    );
  const defaultId = defaultCourseFor(prefs, user.id) ?? "";
  const defaultMissing =
    defaultId && courses && !courses.some((c) => c.id === defaultId);

  return (
    <section className="stack">
      <div className="row">
        <button
          type="button"
          className="link"
          onClick={onBack}
          aria-label="Back"
        >
          ← Back
        </button>
      </div>
      <h1>Settings</h1>

      <label className="stack field">
        <span>Default course</span>
        <select
          aria-label="Default course"
          value={defaultMissing ? "" : defaultId}
          disabled={!courses}
          onChange={(e) =>
            save({
              defaultCourse: e.target.value
                ? { userId: user.id, courseId: e.target.value }
                : null,
            })
          }
        >
          <option value="">None (show my course list)</option>
          {(courses ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="muted">The popup opens this course directly.</span>
        {coursesError && (
          <span className="error-text" role="alert">
            {coursesError}
          </span>
        )}
      </label>

      <label className="stack field">
        <span>Theme</span>
        <select
          aria-label="Theme"
          value={prefs.theme}
          onChange={(e) => save({ theme: e.target.value })}
        >
          {Object.entries(THEME_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>

      <label className="checkbox">
        <input
          type="checkbox"
          checked={prefs.notifyMeetingNotes}
          onChange={(e) => save({ notifyMeetingNotes: e.target.checked })}
        />{" "}
        Notify me when meeting notes are ready
      </label>
      <p className="muted">
        Notifications start once meetings are available in EDNOVA.
      </p>

      {saved && (
        <p className="muted" role="status">
          Saved
        </p>
      )}
    </section>
  );
}
