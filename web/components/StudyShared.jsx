// M-01 ke mushtarka UI hisse: sources ki list, BR-08 label aur topic/document picker.
import { safeMaterialLink } from "@/lib/materials";

/** BR-08: AI ke banaye quiz/notes/summary par "supplementary study aid" ka label. */
export function AiLabel({ text }) {
  return (
    <p className="ai-label" role="note">
      {text ||
        "AI-generated supplementary study aid. Check it against your course materials."}
    </p>
  );
}

/**
 * Jawab ke sources (UC-04: answer with source references). Jo source jawab ne cite kiya wo pehle;
 * link sirf safe ho (https + Classroom/Drive/Docs host, `safeMaterialLink`) to naye tab mein khulta hai,
 * warna sirf title dikhta hai.
 */
export function SourceList({ sources }) {
  if (!sources?.length) return null;
  const ordered = [...sources].sort(
    (a, b) => Number(b.cited) - Number(a.cited) || a.index - b.index,
  );
  return (
    <details className="sources">
      <summary>Sources ({sources.length})</summary>
      <ol>
        {ordered.map((source) => {
          const href = safeMaterialLink(source.link);
          return (
            <li key={source.index}>
              <span className="source-index">[{source.index}]</span>{" "}
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {source.title}
                </a>
              ) : (
                source.title
              )}
              {!source.cited && <span className="muted"> (not cited)</span>}
              <p className="muted snippet">{source.snippet}</p>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

/**
 * UC-05 2a / UC-07 2a: topic likhna ya ek indexed document chunna.
 * `value` = { mode: "topic" | "document", topic, documentId }.
 */
export function TargetPicker({ idPrefix, value, onChange, documents }) {
  return (
    <fieldset className="stack target-picker">
      <legend>Based on</legend>
      <div className="row">
        <label>
          <input
            type="radio"
            name={`${idPrefix}-mode`}
            checked={value.mode === "topic"}
            onChange={() => onChange({ ...value, mode: "topic" })}
          />{" "}
          A topic
        </label>
        <label>
          <input
            type="radio"
            name={`${idPrefix}-mode`}
            checked={value.mode === "document"}
            onChange={() => onChange({ ...value, mode: "document" })}
            disabled={!documents.length}
          />{" "}
          One document
        </label>
      </div>
      {value.mode === "topic" ? (
        <div className="field">
          <label htmlFor={`${idPrefix}-topic`}>Topic</label>
          <input
            id={`${idPrefix}-topic`}
            value={value.topic}
            maxLength={200}
            onChange={(e) => onChange({ ...value, topic: e.target.value })}
            placeholder="e.g. MVC pattern"
          />
        </div>
      ) : (
        <div className="field">
          <label htmlFor={`${idPrefix}-document`}>Document</label>
          <select
            id={`${idPrefix}-document`}
            value={value.documentId}
            onChange={(e) => onChange({ ...value, documentId: e.target.value })}
          >
            <option value="">Choose a document</option>
            {documents.map((doc) => (
              <option key={doc.id} value={doc.id}>
                {doc.title}
              </option>
            ))}
          </select>
        </div>
      )}
    </fieldset>
  );
}

/** Picker ki value se API-08 ka topic/document_id hissa; adhoora ho to null. */
export function targetBody(value) {
  if (value.mode === "topic") {
    const topic = value.topic.trim();
    return topic ? { topic } : null;
  }
  return value.documentId ? { document_id: value.documentId } : null;
}

export const EMPTY_TARGET = { mode: "topic", topic: "", documentId: "" };
