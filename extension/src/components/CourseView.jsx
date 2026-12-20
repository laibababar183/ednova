import { SYNC_LABELS, formatRelative } from "../format";
import { openWebsite } from "../links";
import ChatPanel from "./ChatPanel";

/**
 * Chuna hua course (FR-005: active course; FR-027; Figure 4.17 scene 3): naam, last sync (UC-04 assumption)
 * aur course ki quick chat. Poori history aur baqi tools website par khulte hain.
 */
export default function CourseView({
  course,
  onBack,
  onOpenWebsite = openWebsite,
}) {
  return (
    <section className="stack">
      <div className="row">
        <button
          type="button"
          className="link"
          onClick={onBack}
          aria-label="Back to courses"
        >
          ← Courses
        </button>
      </div>
      <div className="stack course-head">
        <h1>{course.name}</h1>
        <p className="muted">
          {SYNC_LABELS[course.sync_status] ?? course.sync_status}
          {course.last_synced_at &&
            ` · updated ${formatRelative(course.last_synced_at)}`}
        </p>
        <button
          type="button"
          className="link"
          onClick={() => onOpenWebsite(`/courses/${course.id}`)}
        >
          Open on website (full history, quizzes, notes)
        </button>
      </div>
      <ChatPanel key={course.id} course={course} />
    </section>
  );
}
