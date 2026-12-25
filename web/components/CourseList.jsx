import Link from "next/link";
import Icon from "@/components/meeting/Icon";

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
 * Ek course tile (design system ka tile pattern, extension ke course card jaisa): upar teal patti, naam aur
 * section, sync status chip aur aakhri kamyab update (FR-012), indexed materials, failure ki wajah, aur
 * footer mein "Sync now" aur Classroom link. Poori tile course kholti hai (naam ka link tile par phaila hai);
 * footer ke buttons us ke upar hain, is liye "Sync now" dabane se course nahi khulta.
 */
function CourseTile({ course, onSync, notice }) {
  const busy = course.sync_status === "syncing" || notice?.busy;
  return (
    <li className="course-tile">
      <div className="course-tile-head">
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
        <p className={`sync sync-${course.sync_status}`}>
          {STATUS_LABELS[course.sync_status] ?? course.sync_status}
        </p>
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
      {(onSync || course.alternate_link) && (
        <div className="course-tile-actions">
          {onSync && (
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
          {course.alternate_link && (
            <a
              className="tile-icon-link"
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
      )}
    </li>
  );
}

/**
 * User ke Google Classroom courses ke tiles (FR-005, FR-023); khali ho to emptyMessage.
 * `onSync` diya ho to har tile par "Sync now" (FR-012); `notices` har course ka chhota message.
 */
export default function CourseList({
  courses,
  emptyMessage,
  onSync,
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
          notice={notices[course.id]}
        />
      ))}
    </ul>
  );
}
