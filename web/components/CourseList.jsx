// Course ke sync status ke labels (FR-012); asli sync M-03 mein aayega
const STATUS_LABELS = {
  pending: "Waiting for first sync",
  syncing: "Syncing…",
  success: "Up to date",
  failed: "Last sync failed",
};

/** ISO date ko user ki local date/time mein dikhata hai. */
function formatDate(value) {
  return new Date(value).toLocaleString();
}

/** User ke Google Classroom courses ki list (FR-005, FR-023); khali ho to emptyMessage. */
export default function CourseList({ courses, emptyMessage }) {
  if (!courses.length) return <p className="muted">{emptyMessage}</p>;
  return (
    <ul className="course-list">
      {courses.map((course) => (
        <li key={course.id} className="card">
          <h3>{course.name}</h3>
          {course.section && <p className="muted">Section {course.section}</p>}
          <p>
            {STATUS_LABELS[course.sync_status] ?? course.sync_status}
            {course.last_synced_at &&
              ` · Last updated ${formatDate(course.last_synced_at)}`}
          </p>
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
