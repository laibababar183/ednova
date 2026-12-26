import { safeMaterialLink } from "../materials";

/**
 * Jawab/notes/quiz ke sources; jo cite hue wo pehle (UC-04: answer with source references). Link sirf safe
 * ho (https + Classroom/Drive/Docs host, `safeMaterialLink`) to naye tab mein khulta hai, warna sirf title.
 */
export default function Sources({ sources }) {
  if (!sources?.length) return null;
  const ordered = [...sources].sort(
    (a, b) => Number(b.cited) - Number(a.cited) || a.index - b.index,
  );
  return (
    <details className="sources">
      <summary>Sources ({sources.length})</summary>
      <ol>
        {ordered.map((s) => {
          const href = safeMaterialLink(s.link);
          return (
            <li key={s.index}>
              [{s.index}]{" "}
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {s.title}
                </a>
              ) : (
                s.title
              )}
              {!s.cited && <span className="muted"> (not cited)</span>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
