import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api";
import { getChatSessionId, setChatSessionId } from "../chatStore";
import { useSession } from "../session-context";

const MAX_QUESTION_CHARS = 2000;
const HISTORY_PAGE = 100;

/** Jawab ke sources; jawab ne jo cite kiye wo pehle; link naye tab mein (UC-04: answer with source references). */
function Sources({ sources }) {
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

/** Ek message; course mein material na mile to jawab alag nazar aata hai (UC-04 4a). */
function Message({ message }) {
  const insufficient = message.status === "insufficient_course_content";
  return (
    <li
      className={`message ${message.role}${insufficient ? " insufficient" : ""}`}
    >
      <p className="message-text">{message.content}</p>
      {message.role === "assistant" && <Sources sources={message.sources} />}
    </li>
  );
}

/**
 * Course ki quick chat (FR-027, FR-006, FR-007, UC-04, IT-03): sawal sirf isi course ke chat endpoint par
 * jata hai (BR-04); follow-ups usi conversation mein; popup dobara khule to chalti conversation wapas aati hai.
 */
export default function ChatPanel({ course }) {
  const { user, handleError } = useSession();
  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const endRef = useRef(null);
  const base = `/api/courses/${course.id}`;

  /** Chalti conversation ke aakhri messages laata hai; conversation na mile to naye se shuru. */
  const restore = useCallback(async () => {
    setLoading(true);
    setError(null);
    const saved = await getChatSessionId(user.id, course.id);
    if (!saved) {
      setLoading(false);
      return;
    }
    const url = (page) =>
      `${base}/chat-history?session_id=${encodeURIComponent(saved)}&limit=${HISTORY_PAGE}&page=${page}`;
    try {
      let data = await apiRequest(url(1));
      if (data.has_more)
        data = await apiRequest(url(Math.ceil(data.total / HISTORY_PAGE)));
      setSessionId(saved);
      setMessages(data.messages);
    } catch (err) {
      if (err.status === 404) {
        await setChatSessionId(user.id, course.id, null);
      } else {
        const message = handleError(err);
        if (message) setError(message);
      }
    } finally {
      setLoading(false);
    }
  }, [base, course.id, user.id, handleError]);

  useEffect(() => {
    restore();
  }, [restore]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages]);

  /** "New chat": agla sawal nayi conversation shuru karega. */
  async function newChat() {
    await setChatSessionId(user.id, course.id, null);
    setSessionId(null);
    setMessages([]);
    setError(null);
  }

  /** API-06: sawal bhejta hai; error par sawal box mein rehta hai takay dobara bheja ja sake. */
  async function ask(event) {
    event?.preventDefault();
    const text = question.trim();
    if (!text) {
      setError("Please enter a question.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const result = await apiRequest(`${base}/chat`, {
        method: "POST",
        body: {
          question: text,
          ...(sessionId ? { session_id: sessionId } : {}),
        },
      });
      setMessages((prev) => [
        ...prev,
        { id: result.question_message_id, role: "user", content: text },
        {
          id: result.answer_message_id,
          role: "assistant",
          content: result.answer,
          status: result.status,
          sources: result.sources,
        },
      ]);
      setQuestion("");
      if (result.session_id !== sessionId) {
        setSessionId(result.session_id);
        await setChatSessionId(user.id, course.id, result.session_id);
      }
    } catch (err) {
      const message = handleError(err);
      if (message) setError(message);
    } finally {
      setSending(false);
    }
  }

  /** Enter se bhejo, Shift+Enter se nayi line. */
  function onKeyDown(event) {
    if (event.key === "Enter" && !event.shiftKey) ask(event);
  }

  return (
    <section className="stack chat">
      <div className="row spread">
        <h2>Chat</h2>
        <button
          type="button"
          className="link"
          onClick={newChat}
          disabled={sending || messages.length === 0}
        >
          New chat
        </button>
      </div>
      {loading ? (
        <p role="status">Loading conversation…</p>
      ) : messages.length === 0 ? (
        <p className="muted">
          Ask a question about this course. Answers come only from this
          course&apos;s materials.
        </p>
      ) : (
        <ol className="message-list" aria-live="polite">
          {messages.map((m) => (
            <Message key={m.id} message={m} />
          ))}
          <li ref={endRef} aria-hidden="true" className="end" />
        </ol>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <form className="stack" onSubmit={ask}>
        <textarea
          aria-label="Ask a question about this course"
          placeholder="Ask a question about this course…"
          rows={2}
          maxLength={MAX_QUESTION_CHARS}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={loading}
        />
        <button type="submit" disabled={sending || loading}>
          {sending ? "Thinking…" : "Ask"}
        </button>
      </form>
    </section>
  );
}
