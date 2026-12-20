"use client";

import { useCallback, useEffect, useState } from "react";
import { SourceList } from "@/components/StudyShared";
import { apiRequest } from "@/lib/api";

const MAX_QUESTION_CHARS = 2000;

/** Ek chat message: sawal ya jawab (sources ke saath). Insufficient jawab alag dikhta hai (UC-04 4a). */
function Message({ message }) {
  const insufficient = message.status === "insufficient_course_content";
  return (
    <li
      className={`message ${message.role}${insufficient ? " insufficient" : ""}`}
    >
      <p className="message-role">
        {message.role === "user" ? "You" : "EDNOVA"}
      </p>
      <p className="message-text">{message.content}</p>
      {message.role === "assistant" && <SourceList sources={message.sources} />}
    </li>
  );
}

/**
 * Course chat (FR-006, FR-007, UC-04): sawal, grounded jawab sources ke saath, follow-ups aur purane threads.
 * Sirf isi course ka data mangta hai (course id URL mein; ownership backend check karta hai).
 */
export default function ChatPanel({ courseId, onSignedOut }) {
  const [sessions, setSessions] = useState([]);
  const [sessionId, setSessionId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);

  /** 401 par sign-in, warna message dikhata hai. */
  const handleError = useCallback(
    (err) => {
      if (err.status === 401) onSignedOut();
      else setError(err.message);
    },
    [onSignedOut],
  );

  /** FR-007: purane conversation threads. */
  const loadSessions = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/courses/${courseId}/chat-sessions`);
      setSessions(data.sessions);
    } catch (err) {
      handleError(err);
    }
  }, [courseId, handleError]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  /** Ek purana thread kholta hai (API-07). */
  async function openSession(id) {
    setError(null);
    try {
      const data = await apiRequest(
        `/api/courses/${courseId}/chat-history?session_id=${encodeURIComponent(id)}&limit=100`,
      );
      setSessionId(id);
      setMessages(data.messages);
    } catch (err) {
      handleError(err);
    }
  }

  /** Naya conversation shuru karta hai. */
  function newConversation() {
    setSessionId(null);
    setMessages([]);
    setError(null);
  }

  /** API-06: sawal bhejta hai; error par sawal input mein rehta hai takay dobara bheja ja sake. */
  async function ask(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text) {
      setError("Please enter a question.");
      return;
    }
    setSending(true);
    setError(null);
    try {
      const result = await apiRequest(`/api/courses/${courseId}/chat`, {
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
      if (!sessionId) {
        setSessionId(result.session_id);
        loadSessions();
      }
    } catch (err) {
      handleError(err);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="chat-layout">
      <aside className="stack chat-sessions" aria-label="Conversations">
        <button type="button" className="secondary" onClick={newConversation}>
          New conversation
        </button>
        {sessions.length === 0 ? (
          <p className="muted">No conversations yet.</p>
        ) : (
          <ul className="plain-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className={`link-button${s.id === sessionId ? " active" : ""}`}
                  onClick={() => openSession(s.id)}
                >
                  {s.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <section className="stack chat-main">
        {messages.length === 0 ? (
          <p className="muted">
            Ask a question about this course. Answers come only from this
            course&apos;s materials.
          </p>
        ) : (
          <ol className="message-list" aria-live="polite">
            {messages.map((m) => (
              <Message key={m.id} message={m} />
            ))}
          </ol>
        )}
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <form className="stack" onSubmit={ask}>
          <label htmlFor="chat-question">Your question</label>
          <textarea
            id="chat-question"
            rows={3}
            maxLength={MAX_QUESTION_CHARS}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <div className="row">
            <button type="submit" disabled={sending}>
              {sending ? "Thinking…" : "Ask"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
