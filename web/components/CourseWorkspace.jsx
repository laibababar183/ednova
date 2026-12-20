"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import ChatPanel from "@/components/ChatPanel";
import NotesPanel from "@/components/NotesPanel";
import QuizPanel from "@/components/QuizPanel";
import { apiRequest } from "@/lib/api";

const TABS = [
  ["chat", "Chat"],
  ["quiz", "Quiz"],
  ["notes", "Notes & summaries"],
];

/**
 * Selected course ka page (FR-005: course selection identifies the active course; UC-04..UC-07).
 * Course ka naam aur last sync (UC-04 assumption) dikhata hai, aur Chat / Quiz / Notes tabs.
 * Course is user ka na ho to backend 403 deta hai aur page error dikhata hai (NFR-05).
 */
export default function CourseWorkspace({ courseId, onSignedOut }) {
  const [state, setState] = useState({ status: "loading" });
  const [tab, setTab] = useState("chat");

  /** Course (course list se) aur us ke indexed documents laata hai. */
  const load = useCallback(async () => {
    try {
      const [courses, docs] = await Promise.all([
        apiRequest("/api/courses"),
        apiRequest(`/api/courses/${courseId}/documents`),
      ]);
      const course = courses.courses.find((c) => c.id === courseId);
      if (!course) {
        setState({ status: "error", message: "This course was not found." });
        return;
      }
      setState({ status: "ready", course, documents: docs.documents });
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setState({ status: "error", message: err.message });
    }
  }, [courseId, onSignedOut]);

  useEffect(() => {
    load();
  }, [load]);

  if (state.status === "loading")
    return (
      <p className="loading" role="status">
        Loading course…
      </p>
    );
  if (state.status === "error") {
    return (
      <div className="stack">
        <p className="alert" role="alert">
          {state.message}
        </p>
        <Link href="/dashboard">Back to dashboard</Link>
      </div>
    );
  }

  const { course, documents } = state;
  return (
    <div className="stack">
      <div className="row spread page-header">
        <div className="course-title">
          <h1>{course.name}</h1>
          <p className="muted">
            {course.last_synced_at
              ? `Course content last updated ${new Date(course.last_synced_at).toLocaleString()}`
              : "Course content has not finished its first update yet."}
            {course.sync_status === "syncing" && " · Updating now…"}
          </p>
        </div>
        <Link href="/dashboard">Back to dashboard</Link>
      </div>

      <div className="tabs" role="tablist" aria-label="Course tools">
        {TABS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "tab active" : "tab"}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel">
        {tab === "chat" && (
          <ChatPanel courseId={courseId} onSignedOut={onSignedOut} />
        )}
        {tab === "quiz" && (
          <QuizPanel
            courseId={courseId}
            documents={documents}
            onSignedOut={onSignedOut}
          />
        )}
        {tab === "notes" && (
          <NotesPanel
            courseId={courseId}
            documents={documents}
            onSignedOut={onSignedOut}
          />
        )}
      </div>
    </div>
  );
}
