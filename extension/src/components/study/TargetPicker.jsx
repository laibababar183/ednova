export const EMPTY_TARGET = { mode: "topic", topic: "", documentId: "" };
const MAX_TOPIC_CHARS = 200;

/** Picker ki value se API-08 ka topic ya document_id; adhoora ho to null. */
export function targetBody(value) {
  if (value.mode === "topic") {
    const topic = value.topic.trim();
    return topic ? { topic } : null;
  }
  return value.documentId ? { document_id: value.documentId } : null;
}

/** UC-05 2a / UC-07 2a: topic likhna ya course ka ek indexed document chunna. */
export default function TargetPicker({ idPrefix, value, onChange, documents }) {
  const docs = documents ?? [];
  return (
    <fieldset className="stack picker">
      <legend className="muted">Based on</legend>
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
            disabled={docs.length === 0}
          />{" "}
          One document
        </label>
      </div>
      {value.mode === "topic" ? (
        <input
          type="text"
          aria-label="Topic"
          placeholder="e.g. MPI collective communication"
          maxLength={MAX_TOPIC_CHARS}
          value={value.topic}
          onChange={(e) => onChange({ ...value, topic: e.target.value })}
        />
      ) : (
        <select
          aria-label="Document"
          value={value.documentId}
          onChange={(e) => onChange({ ...value, documentId: e.target.value })}
        >
          <option value="">Choose a document</option>
          {docs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
      )}
    </fieldset>
  );
}
