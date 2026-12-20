import { useCallback, useState } from "react";
import { apiRequest } from "../api";
import { SYNC_LABELS, formatRelative } from "../format";
import { openWebsite } from "../links";
import { useSession } from "../session-context";
import ChatPanel from "./ChatPanel";
import MaterialsTab from "./MaterialsTab";
import NotesTab from "./NotesTab";
import QuizTab from "./QuizTab";

// Figure 4.17 scene 3-5: Chat, Notes, Quiz, Materials
const TABS = [
  ["chat", "Chat"],
  ["notes", "Notes"],
  ["quiz", "Quiz"],
  ["materials", "Materials"],
];

/**
 * Chuna hua course (FR-005, FR-027, UI-07): naam, last sync (UC-04 assumption) aur tabs.
 * Har tab pehli dafa chunne par banta hai aur phir chhupa rehta hai, takay tab badalne se adhoora quiz ya
 * sawal zaya na ho. Indexed documents (Notes/Quiz picker aur Materials) ek hi dafa aate hain.
 */
export default function CourseView({
  course,
  onBack,
  onOpenWebsite = openWebsite,
}) {
  const { handleError } = useSession();
  const [tab, setTab] = useState("chat");
  const [visited, setVisited] = useState(() => new Set(["chat"]));
  const [documents, setDocuments] = useState(null);
  const [docsError, setDocsError] = useState(null);

  /** Course ke indexed documents (API: GET /api/courses/{id}/documents). */
  const loadDocuments = useCallback(async () => {
    setDocsError(null);
    try {
      const data = await apiRequest(`/api/courses/${course.id}/documents`);
      setDocuments(data.documents);
    } catch (err) {
      const text = handleError(err);
      if (text) setDocsError(text);
    }
  }, [course.id, handleError]);

  /** Tab badalta hai; pehli dafa kisi study tab par documents laata hai. */
  function choose(value) {
    setTab(value);
    setVisited((prev) => new Set(prev).add(value));
    if (value !== "chat" && documents === null && !docsError) loadDocuments();
  }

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
          Open on website
        </button>
      </div>
      <div className="tabs" role="tablist" aria-label="Course tools">
        {TABS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={`tab-${value}`}
            aria-selected={tab === value}
            aria-controls={`panel-${value}`}
            className={tab === value ? "tab active" : "tab"}
            onClick={() => choose(value)}
          >
            {label}
          </button>
        ))}
      </div>
      {TABS.map(([value]) =>
        visited.has(value) ? (
          <div
            key={value}
            role="tabpanel"
            id={`panel-${value}`}
            aria-labelledby={`tab-${value}`}
            hidden={tab !== value}
          >
            {value === "chat" && <ChatPanel course={course} />}
            {value === "notes" && (
              <NotesTab course={course} documents={documents} />
            )}
            {value === "quiz" && (
              <QuizTab course={course} documents={documents} />
            )}
            {value === "materials" && (
              <MaterialsTab
                documents={documents}
                error={docsError}
                onRetry={loadDocuments}
              />
            )}
          </div>
        ) : null,
      )}
    </section>
  );
}
