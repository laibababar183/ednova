"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "@/lib/api";
import { notifyCoursesChanged } from "@/lib/courseEvents";

/** Checkbox ka label: naam aur section, taake same naam wali classes alag pehchani jayen. */
export function classLabel(course) {
  return course.section
    ? `${course.name}, Section ${course.section}`
    : course.name;
}

/**
 * Settings > "Classes on EDNOVA" (Hide class, user-approved addition): saari classes checkbox ke saath;
 * tick = dashboard, sidebar aur extension mein dikhe. Ek "Save" se saari tabdeeliyan ek request mein
 * (POST /api/courses/visibility). Hidden classes ka sync band rehta hai, indexed data nahi mitta.
 * Session expire ho to onSignedOut().
 */
export default function CourseVisibilitySettings({ onSignedOut }) {
  const [courses, setCourses] = useState(null);
  const [shown, setShown] = useState(() => new Set());
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [saving, setSaving] = useState(false);

  /** Saari classes (hidden bhi) laata hai aur ticks ko saved halat par rakhta hai. */
  const apply = useCallback((list) => {
    setCourses(list);
    setShown(new Set(list.filter((c) => !c.hidden).map((c) => c.id)));
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest("/api/courses?include_hidden=true")
      .then((data) => {
        if (active) apply(data.courses);
      })
      .catch((err) => {
        if (!active) return;
        if (err.status === 401) onSignedOut();
        else setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [apply, onSignedOut]);

  // Saved halat se kya badla: kaun si classes chhupani hain aur kaun si dikhani
  const changes = useMemo(() => {
    const list = courses ?? [];
    return {
      hide: list.filter((c) => !c.hidden && !shown.has(c.id)).map((c) => c.id),
      show: list.filter((c) => c.hidden && shown.has(c.id)).map((c) => c.id),
    };
  }, [courses, shown]);
  const dirty = changes.hide.length + changes.show.length > 0;

  /** Ek class ka tick badalta hai (abhi save nahi). */
  function toggle(courseId) {
    setNotice(null);
    setShown((prev) => {
      const next = new Set(prev);
      if (next.has(courseId)) next.delete(courseId);
      else next.add(courseId);
      return next;
    });
  }

  /** Saari tabdeeliyan ek request mein save karta hai, phir sidebar ko batata hai. */
  async function save() {
    setSaving(true);
    setNotice(null);
    try {
      const data = await apiRequest("/api/courses/visibility", {
        method: "POST",
        body: changes,
      });
      apply(data.courses);
      const hiddenCount = data.courses.filter((c) => c.hidden).length;
      setNotice({
        kind: "status",
        text: `Saved. ${data.courses.length - hiddenCount} classes shown, ${hiddenCount} hidden.`,
      });
      notifyCoursesChanged();
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setNotice({ kind: "alert", text: err.message });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="classes-heading">
      <h2 id="classes-heading">Classes on EDNOVA</h2>
      <p className="hint">
        Tick the classes you want on your dashboard, in the sidebar and in the
        extension. Hidden classes are not updated; their indexed content stays.
      </p>
      {error && <p role="alert">{error}</p>}
      {!error && !courses && (
        <p className="loading" role="status">
          Loading classes…
        </p>
      )}
      {courses && courses.length === 0 && (
        <p className="muted">No classes yet.</p>
      )}
      {courses && courses.length > 0 && (
        <>
          <p className="muted">
            {shown.size} of {courses.length} shown
          </p>
          <ul className="class-checklist" aria-label="Classes to show">
            {courses.map((course) => (
              <li key={course.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={shown.has(course.id)}
                    onChange={() => toggle(course.id)}
                  />
                  {classLabel(course)}
                </label>
              </li>
            ))}
          </ul>
          <div className="row">
            <button type="button" onClick={save} disabled={!dirty || saving}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      )}
      {notice && <p role={notice.kind}>{notice.text}</p>}
    </section>
  );
}
