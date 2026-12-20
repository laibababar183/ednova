/** Jawab/notes/quiz ke sources; jo cite hue wo pehle; link naye tab mein (UC-04: answer with source references). */
export default function Sources({ sources }) {
  if (!sources?.length) return null;
  const ordered = [...sources].sort(
    (a, b) => Number(b.cited) - Number(a.cited) || a.index - b.index,
  );
  return (
    <details className="sources">
      <summary>Sources ({sources.length})</summary>
      <ol>
        {ordered.map((s) => (
          <li key={s.index}>
            [{s.index}]{" "}
            {s.link ? (
              <a href={s.link} target="_blank" rel="noopener noreferrer">
                {s.title}
              </a>
            ) : (
              s.title
            )}
            {!s.cited && <span className="muted"> (not cited)</span>}
          </li>
        ))}
      </ol>
    </details>
  );
}
