"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import ChatPanel from "@/components/ChatPanel";
import MaterialsPanel from "@/components/MaterialsPanel";
import NotesPanel from "@/components/NotesPanel";
import QuizPanel from "@/components/QuizPanel";
import { apiRequest } from "@/lib/api";

// Backend MeetingCreate.title ki hadd (MAX_TITLE_CHARS)
const MAX_MEETING_TITLE = 120;

const TABS = [
  ["chat", "Chat"],
  ["quiz", "Quiz"],
  ["notes", "Notes & summaries"],
  // User-approved addition (extension ke Materials tab ke barabar): course ke indexed materials
  ["materials", "Materials"],
];

/**
 * Selected course ka page (FR-005: course selection identifies the active course; UC-04..UC-07).
 * Course ka naam aur last sync (UC-04 assumption) dikhata hai, aur Chat / Quiz / Notes tabs.
 * Course is user ka na ho to backend 403 deta hai aur page error dikhata hai (NFR-05).
 * "Start meeting" (FR-013, API-10) chhota form kholta hai (Figure 4.14 scene 2): optional title aur
 * "Enable waiting room" (pehle se on; waiting room SRS se addition, user ki manzoori se). "Create meeting"
 * meeting banata hai aur `onOpenMeeting(linkToken)` se room kholta hai.
 */
export default function CourseWorkspace({
  courseId,
  onSignedOut,
  onOpenMeeting = () => {},
}) {
  const [state, setState] = useState({ status: "loading" });
  const [tab, setTab] = useState("chat");
  const [meetingState, setMeetingState] = useState({ status: "idle" });
  const [meetingForm, setMeetingForm] = useState(null); // null | { title, waitingRoom }

  /** FR-013: meeting banao; fail ho (error, 429) to error aur retry, koi link nahi dikhta. */
  const startMeeting = async (event) => {
    event?.preventDefault();
    setMeetingState({ status: "creating" });
    try {
      const title = meetingForm.title.trim();
      const meeting = await apiRequest(`/api/courses/${courseId}/meetings`, {
        method: "POST",
        body: { title: title || null, waiting_room: meetingForm.waitingRoom },
      });
      setMeetingState({ status: "idle" });
      onOpenMeeting(meeting.id);
    } catch (err) {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      setMeetingState({ status: "error", message: err.message });
    }
  };

  /** Course (course list se) aur us ke indexed documents laata hai. */
  const load = useCallback(async () => {
    try {
      const [courses, docs] = await Promise.all([
        // Hidden class ka page bhi seedha link se khulta hai (user ki apni class)
        apiRequest("/api/courses?include_hidden=true"),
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
      {/* Course banner (design system): teal patti, naam, section aur aakhri update; actions daayen */}
      <header className="course-banner">
        <div className="course-title">
          <h1>{course.name}</h1>
          {course.section && (
            <p className="course-section">Section {course.section}</p>
          )}
          {course.hidden && (
            <p className="muted">
              <span className="chip">Hidden</span> EDNOVA does not update this
              class. Unhide it from the dashboard.
            </p>
          )}
          <p className="muted">
            {course.last_synced_at
              ? `Course content last updated ${new Date(course.last_synced_at).toLocaleString()}`
              : "Course content has not finished its first update yet."}
            {course.sync_status === "syncing" && " · Updating now…"}
          </p>
        </div>
        <div className="row course-banner-actions">
          <button
            type="button"
            onClick={() =>
              setMeetingForm(
                (current) => current || { title: "", waitingRoom: true },
              )
            }
            disabled={Boolean(meetingForm)}
          >
            Start meeting
          </button>
          {!course.hidden && (
            <Link href={`/performance?course=${encodeURIComponent(course.id)}`}>
              View performance
            </Link>
          )}
          <Link href="/dashboard">Back to dashboard</Link>
        </div>
      </header>

      {meetingForm && (
        <form
          className="card stack"
          aria-label="Create a meeting"
          onSubmit={startMeeting}
        >
          <h2>Create a meeting</h2>
          <div className="field">
            <label htmlFor="meeting-title">Meeting title (optional)</label>
            <input
              id="meeting-title"
              value={meetingForm.title}
              maxLength={MAX_MEETING_TITLE}
              placeholder={`${course.name} meeting`}
              onChange={(e) =>
                setMeetingForm({ ...meetingForm, title: e.target.value })
              }
            />
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              role="switch"
              checked={meetingForm.waitingRoom}
              onChange={(e) =>
                setMeetingForm({
                  ...meetingForm,
                  waitingRoom: e.target.checked,
                })
              }
            />
            Enable waiting room
          </label>
          <p className="hint">
            {meetingForm.waitingRoom
              ? "People wait until you let them in."
              : "Anyone with the link joins straight away."}
          </p>
          <div className="row">
            <button type="submit" disabled={meetingState.status === "creating"}>
              {meetingState.status === "creating"
                ? "Creating…"
                : "Create meeting"}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMeetingForm(null);
                setMeetingState({ status: "idle" });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {meetingState.status === "error" && (
        <div className="notice error" role="alert">
          <p>Could not start the meeting. {meetingState.message}</p>
          <button type="button" className="secondary" onClick={startMeeting}>
            Try again
          </button>
        </div>
      )}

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
        {tab === "materials" && (
          <MaterialsPanel courseId={courseId} onSignedOut={onSignedOut} />
        )}
      </div>
    </div>
  );
}
