import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api";
import { useSession } from "../session-context";
import Sources from "./Sources";
import AiLabel from "./study/AiLabel";
import TargetPicker, { EMPTY_TARGET, targetBody } from "./study/TargetPicker";

/** Ek note/summary: content saade text ke taur par (koi HTML nahi), BR-08 label, coverage note aur sources. */
function NoteCard({ note, open }) {
  return (
    <li>
      <details className="card" open={open}>
        <summary className="note-title">{note.title}</summary>
        <div className="stack note-body">
          <AiLabel text={note.label} />
          {note.coverage_note && <p className="muted">{note.coverage_note}</p>}
          <p className="note-content">{note.content}</p>
          <Sources sources={note.sources} />
        </div>
      </details>
    </li>
  );
}

/**
 * Notes tab (FR-009, UC-07, Figure 4.17 scene 4): topic ya ek document ke structured notes ya summary
 * (API-08), aur course ke saved notes. Material na ho to backend ka saaf message (BR-04).
 */
export default function NotesTab({ course, documents }) {
  const { handleError } = useSession();
  const [kind, setKind] = useState("notes");
  const [target, setTarget] = useState(EMPTY_TARGET);
  const [notes, setNotes] = useState(null);
  const [newId, setNewId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  /** Saved notes/summaries laata hai. */
  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await apiRequest(`/api/courses/${course.id}/notes`);
      setNotes(data.notes);
    } catch (err) {
      const text = handleError(err);
      if (text) setError(text);
    }
  }, [course.id, handleError]);

  useEffect(() => {
    load();
  }, [load]);

  /** API-08: notes ya summary banwata hai. */
  async function generate(event) {
    event.preventDefault();
    const part = targetBody(target);
    if (!part) {
      setError("Enter a topic or choose a document.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiRequest(`/api/courses/${course.id}/study-tools`, {
        method: "POST",
        body: { type: kind, ...part },
      });
      setMessage(result.message ?? null);
      if (result.status === "generated" && result.note) {
        setNotes((prev) => [result.note, ...(prev ?? [])]);
        setNewId(result.note.id);
      }
    } catch (err) {
      const text = handleError(err);
      if (text) setError(text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="stack">
      <form className="stack card" onSubmit={generate}>
        <h2>Generate study notes</h2>
        <div className="row" role="radiogroup" aria-label="Output type">
          {[
            ["notes", "Structured notes"],
            ["summary", "Summary"],
          ].map(([value, label]) => (
            <label key={value}>
              <input
                type="radio"
                name="note-kind"
                checked={kind === value}
                onChange={() => setKind(value)}
              />{" "}
              {label}
            </label>
          ))}
        </div>
        <TargetPicker
          idPrefix="notes"
          value={target}
          onChange={setTarget}
          documents={documents}
        />
        <button type="submit" disabled={busy}>
          {busy
            ? "Writing…"
            : kind === "notes"
              ? "Generate notes"
              : "Generate summary"}
        </button>
      </form>
      {message && (
        <p className="notice" role="status">
          {message}
        </p>
      )}
      {error && (
        <div className="notice error" role="alert">
          <p>{error}</p>
          {notes === null && (
            <button type="button" className="secondary" onClick={load}>
              Try again
            </button>
          )}
        </div>
      )}
      <h2>Saved notes</h2>
      {notes === null && !error && (
        <p className="loading" role="status">
          Loading notes…
        </p>
      )}
      {notes?.length === 0 && <p className="muted">No notes yet.</p>}
      {notes?.length > 0 && (
        <ul className="plain-list">
          {notes.map((note) => (
            <NoteCard key={note.id} note={note} open={note.id === newId} />
          ))}
        </ul>
      )}
    </section>
  );
}
