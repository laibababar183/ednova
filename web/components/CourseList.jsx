"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/meeting/Icon";
import { initialOf } from "@/components/meeting/layout";

// Course ke sync status ke labels (FR-012, SRS Figure 4.6 states)
const STATUS_LABELS = {
  pending: "Waiting for first sync",
  syncing: "Updating course content…",
  success: "Up to date",
  failed: "Last update failed",
};

/** ISO date ko user ki local date/time mein dikhata hai. */
function formatDate(value) {
  return new Date(value).toLocaleString();
}

/** Indexed materials ki ginti (FR-027 jaisa extension mein). */
function materialLabel(count) {
  return count === 1 ? "1 material indexed" : `${count} materials indexed`;
}

/**
 * Tile ka ⋮ menu (Hide class, user-approved addition): "Hide class" ya hidden tile par "Unhide class".
 * Bahar click ya Escape se band hota hai; Escape par focus wapas ⋮ button par.
 */
function TileMenu({ course, onToggleHidden }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const buttonRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    /** Menu ke bahar click par band. */
    const onPointer = (event) => {
      if (!boxRef.current?.contains(event.target)) setOpen(false);
    };
    /** Escape par band aur focus wapas button par. */
    const onKey = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="tile-menu" ref={boxRef}>
      <button
        type="button"
        ref={buttonRef}
        className="tile-icon-button"
        aria-label={`More options for ${course.name}`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" size={18} />
      </button>
      {open && (
        <div
          className="tile-menu-list"
          role="group"
          aria-label={`Options for ${course.name}`}
        >
          <button
            type="button"
            className="tile-menu-item"
            onClick={() => {
              setOpen(false);
              onToggleHidden(course);
            }}
          >
            <Icon name={course.hidden ? "eye" : "eyeOff"} size={16} />
            {course.hidden ? "Unhide class" : "Hide class"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Ek course tile (design system ka tile pattern, SRS Figure 5.7 jaisa): upar course ka pehla harf
 * aur sync status badge, phir naam, section aur aakhri kamyab update (FR-012), indexed materials, failure ki wajah, aur
 * footer mein "Sync now", ⋮ menu (Hide class) aur Classroom link. Poori tile course kholti hai (naam ka link
 * tile par phaila hai); footer ke buttons us ke upar hain, is liye unhein dabane se course nahi khulta.
 * Hidden tile par "Sync now" ki jagah "Unhide" (hidden class ka sync band hai).
 */
function CourseTile({ course, onSync, onToggleHidden, notice }) {
  const busy = course.sync_status === "syncing" || notice?.busy;
  const canSync = Boolean(onSync) && !course.hidden;
  const showUnhide = Boolean(onToggleHidden) && course.hidden;
  const hasActions =
    canSync || showUnhide || onToggleHidden || course.alternate_link;
  return (
    <li className="course-tile">
      <div className="course-tile-head">
        <div className="course-tile-top">
          <span className="course-initial" aria-hidden="true">
            {initialOf(course.name)}
          </span>
          <p className={`sync sync-${course.sync_status}`}>
            {STATUS_LABELS[course.sync_status] ?? course.sync_status}
          </p>
        </div>
        <h3>
          <Link
            className="course-tile-link"
            href={`/courses/${course.id}`}
            aria-label={`Open ${course.name}`}
          >
            {course.name}
          </Link>
        </h3>
        {course.section && <p className="muted">Section {course.section}</p>}
      </div>
      <div className="course-tile-body">
        <p className="muted">
          {course.last_synced_at
            ? `Last updated ${formatDate(course.last_synced_at)}`
            : "Not updated yet"}
        </p>
        <p className="muted">{materialLabel(course.material_count ?? 0)}</p>
        {course.sync_status === "failed" && course.sync_error_message && (
          <p className="alert">{course.sync_error_message}</p>
        )}
        {notice?.text && (
          <p className={notice.error ? "alert" : "muted"}>{notice.text}</p>
        )}
      </div>
      {hasActions && (
        <div className="course-tile-actions">
          {canSync && (
            <button
              type="button"
              className="secondary"
              onClick={() => onSync(course.id)}
              disabled={busy}
              aria-label={`Sync ${course.name} now`}
            >
              <Icon name="refresh" size={16} />
              {busy ? "Updating…" : "Sync now"}
            </button>
          )}
          {showUnhide && (
            <button
              type="button"
              className="secondary"
              onClick={() => onToggleHidden(course)}
              disabled={notice?.busy}
              aria-label={`Unhide ${course.name}`}
            >
              <Icon name="eye" size={16} />
              Unhide
            </button>
          )}
          <div className="tile-actions-end">
            {onToggleHidden && (
              <TileMenu course={course} onToggleHidden={onToggleHidden} />
            )}
            {course.alternate_link && (
              <a
                className="tile-icon-button"
                href={course.alternate_link}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${course.name} in Google Classroom`}
                title="Open in Google Classroom"
              >
                <Icon name="external" size={18} />
              </a>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * User ke Google Classroom courses ke tiles (FR-005, FR-023); khali ho to emptyMessage.
 * `onSync` diya ho to har (visible) tile par "Sync now" (FR-012); `onToggleHidden(course)` diya ho to ⋮ menu
 * mein Hide/Unhide class; `notices` har course ka chhota message.
 */
export default function CourseList({
  courses,
  emptyMessage,
  onSync,
  onToggleHidden,
  notices = {},
}) {
  if (!courses.length) return <p className="muted">{emptyMessage}</p>;
  return (
    <ul className="course-grid">
      {courses.map((course) => (
        <CourseTile
          key={course.id}
          course={course}
          onSync={onSync}
          onToggleHidden={onToggleHidden}
          notice={notices[course.id]}
        />
      ))}
    </ul>
  );
}
