"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AiLabel,
  EMPTY_TARGET,
  SourceList,
  TargetPicker,
  targetBody,
} from "@/components/StudyShared";
import { apiRequest } from "@/lib/api";

/** Ek saved note/summary: content saade text ke taur par (koi HTML inject nahi), sources aur BR-08 label. */
function NoteCard({ note }) {
  return (
    <article className="card stack note">
      <h4>{note.title}</h4>
      <AiLabel text={note.label} />
      {note.coverage_note && <p className="muted">{note.coverage_note}</p>}
      <div className="note-content">{note.content}</div>
      <SourceList sources={note.sources} />
    </article>
  );
}

/**
 * Notes tab (FR-009, UC-07): topic ya ek document ke structured notes ya summary; saved list.
 * Material na ho ya document index na ho to backend ka saaf message dikhta hai.
 */
export default function NotesPanel({ courseId, documents, onSignedOut }) {
  const [kind, setKind] = useState("notes");
  const [target, setTarget] = useState(EMPTY_TARGET);
  const [notes, setNotes] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  /** 401 par sign-in, warna error message. */
  const handleError = useCallback(
    (err) => {
      if (err.status === 401) onSignedOut();
      else setError(err.message);
    },
    [onSignedOut],
  );

  /** Saved notes/summaries. */
  const loadNotes = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/courses/${courseId}/notes`);
      setNotes(data.notes);
    } catch (err) {
      handleError(err);
    }
  }, [courseId, handleError]);

  useEffect(() => {
    loadNotes();
  }, [loadNotes]);

  /** API-08: notes ya summary generate karta hai. */
  async function generate(event) {
    event.preventDefault();
    const targetPart = targetBody(target);
    if (!targetPart) {
      setError("Enter a topic or choose a document.");
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await apiRequest(`/api/courses/${courseId}/study-tools`, {
        method: "POST",
        body: { type: kind, ...targetPart },
      });
      setMessage(result.message);
      if (result.status === "generated") {
        setNotes((prev) => [result.note, ...prev]);
      }
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <form className="card stack study-form" onSubmit={generate}>
        <h3>Create notes or a summary</h3>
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
              ? "Create notes"
              : "Create summary"}
        </button>
      </form>

      {message && <p className="muted">{message}</p>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      <section className="stack" aria-label="Saved notes">
        <h3>Saved notes and summaries</h3>
        {notes.length === 0 ? (
          <p className="muted">Nothing saved yet.</p>
        ) : (
          notes.map((note) => <NoteCard key={note.id} note={note} />)
        )}
      </section>
    </div>
  );
}
