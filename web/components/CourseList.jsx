import Link from "next/link";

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

/** Ek course ka sync hissa: status, aakhri kamyab update, failure ki wajah aur "Sync now" (FR-012). */
function SyncInfo({ course, onSync, notice }) {
  const busy = course.sync_status === "syncing" || notice?.busy;
  return (
    <div className="stack">
      <p className={`sync sync-${course.sync_status}`}>
        {STATUS_LABELS[course.sync_status] ?? course.sync_status}
        {course.last_synced_at &&
          ` · Last updated ${formatDate(course.last_synced_at)}`}
      </p>
      {course.sync_status === "failed" && course.sync_error_message && (
        <p className="alert">{course.sync_error_message}</p>
      )}
      {notice?.text && (
        <p className={notice.error ? "alert" : "muted"}>{notice.text}</p>
      )}
      {onSync && (
        <button
          type="button"
          className="secondary"
          onClick={() => onSync(course.id)}
          disabled={busy}
          aria-label={`Sync ${course.name} now`}
        >
          {busy ? "Updating…" : "Sync now"}
        </button>
      )}
    </div>
  );
}

/**
 * User ke Google Classroom courses ki list (FR-005, FR-023); khali ho to emptyMessage.
 * `onSync` diya ho to har course par "Sync now" button; `notices` har course ka chhota message.
 */
export default function CourseList({
  courses,
  emptyMessage,
  onSync,
  notices = {},
}) {
  if (!courses.length) return <p className="muted">{emptyMessage}</p>;
  return (
    <ul className="course-list">
      {courses.map((course) => (
        <li key={course.id} className="card">
          <h3>{course.name}</h3>
          {course.section && <p className="muted">Section {course.section}</p>}
          <SyncInfo
            course={course}
            onSync={onSync}
            notice={notices[course.id]}
          />
          <Link
            className="course-open"
            href={`/courses/${course.id}`}
            aria-label={`Open ${course.name}`}
          >
            Open course: chat, quizzes and notes
          </Link>
          {course.alternate_link && (
            <a href={course.alternate_link} target="_blank" rel="noreferrer">
              Open in Google Classroom
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
