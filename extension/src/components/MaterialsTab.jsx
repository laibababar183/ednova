import { materialKind, safeMaterialLink } from "../materials";
import ErrorNotice from "./ErrorNotice";

/**
 * Materials tab (UI-07 "course materials", Figure 4.17): course ke indexed materials (API: /documents),
 * jin se chat, notes aur quiz jawab dete hain. Link Google Classroom/Drive par naye tab mein khulta hai;
 * sirf safe link (https + Classroom/Drive/Docs host) dikhta hai, baqi par "Open" nahi aata.
 */
export default function MaterialsTab({ documents, error, onRetry }) {
  if (error) return <ErrorNotice message={error} onRetry={onRetry} />;
  if (documents === null)
    return (
      <p className="loading" role="status">
        Loading materials…
      </p>
    );
  if (documents.length === 0) {
    return (
      <p className="muted">
        No indexed materials yet. They appear here after the course content is
        updated.
      </p>
    );
  }
  return (
    <section className="stack">
      <h2>Indexed materials ({documents.length})</h2>
      <ul className="plain-list stack">
        {documents.map((doc) => {
          const href = safeMaterialLink(doc.link);
          return (
            <li key={doc.id} className="card material">
              <span className="course-name">{doc.title}</span>
              <span className="muted">{materialKind(doc)}</span>
              {href && (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  Open
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
