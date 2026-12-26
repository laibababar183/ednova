"use client";

import { useCallback, useEffect, useState } from "react";
import BarChart from "@/components/charts/BarChart";
import TrendLine from "@/components/charts/TrendLine";
import { apiRequest } from "@/lib/api";
import { safeMaterialLink } from "@/lib/materials";
import {
  RANGES,
  dueText,
  formatPercent,
  gradeText,
  performanceUrl,
  rangeLabel,
  shortDay,
  topicReason,
} from "@/lib/performance";

/** Skeleton jab tak dashboard load ho raha hai. */
function LoadingCards() {
  return (
    <div className="stack" role="status">
      <span className="visually-hidden">Loading performance…</span>
      <div className="stat-grid" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="stat-card">
            <span className="skeleton skeleton-chip" />
            <span className="skeleton skeleton-title" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Ek stat card: label, bari value aur chhota note. */
function StatCard({ label, value, note }) {
  return (
    <div className="stat-card">
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {note && <p className="hint">{note}</p>}
    </div>
  );
}

/** FR-035: engagement score ke teen hisse; missing hissa saaf likha jata hai (UT-09, BR-09). */
function EngagementParts({ engagement }) {
  return (
    <section className="card stack" aria-labelledby="engagement-heading">
      <h2 id="engagement-heading">Engagement score</h2>
      <p className="hint">
        Weights: chat activity 30%, quiz performance 40%, assignment completion
        30%. A part with no data is left out, never guessed.
      </p>
      <ul className="topic-list">
        {engagement.parts.map((part) => (
          <li key={part.key}>
            <div className="row spread">
              <strong>{part.label}</strong>
              <span>
                {part.available ? `${Math.round(part.value)} / 100` : "Missing"}
              </span>
            </div>
            {part.available && (
              <div
                className="meter"
                role="img"
                aria-label={`${part.label}: ${Math.round(part.value)} out of 100`}
              >
                <div
                  className="meter-fill"
                  style={{ width: `${part.value}%` }}
                />
              </div>
            )}
            <span className="hint">{part.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** UI-06: study activity (sawal per din/hafta) aur quiz scores ke charts. */
function ActivityCharts({ data }) {
  const unit = data.activity_bucket === "day" ? "day" : "week";
  const bars = data.activity.map((p) => ({
    label: shortDay(p.start),
    value: p.questions,
    title: `${unit === "week" ? "Week of " : ""}${shortDay(p.start)}: ${p.questions} question${p.questions === 1 ? "" : "s"}, ${p.quiz_attempts} quiz attempt${p.quiz_attempts === 1 ? "" : "s"}`,
  }));
  const trend = data.quiz_trend.map((q, i) => {
    const day = new Date(q.attempted_at).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    return {
      key: `${q.attempted_at}-${i}`,
      label: day,
      value: q.percent,
      title: `${day}, ${q.topic}: ${formatPercent(q.percent)}`,
    };
  });
  return (
    <div className="insight-columns">
      <section className="card stack" aria-labelledby="activity-heading">
        <h2 id="activity-heading">Questions asked per {unit}</h2>
        {bars.length ? (
          <BarChart
            points={bars}
            ariaLabel={`Questions asked per ${unit}, ${rangeLabel(data.range).toLowerCase()}`}
            columns={[unit === "day" ? "Day" : "Week of", "Questions"]}
          />
        ) : (
          <p className="muted">No chat activity yet.</p>
        )}
      </section>
      <section className="card stack" aria-labelledby="quiz-heading">
        <h2 id="quiz-heading">Quiz scores</h2>
        {trend.length ? (
          <TrendLine
            points={trend}
            ariaLabel={`Quiz scores, ${rangeLabel(data.range).toLowerCase()}`}
            columns={["Quiz", "Score"]}
          />
        ) : (
          <p className="muted">No scored quiz in this period.</p>
        )}
      </section>
    </div>
  );
}

/** FR-033: strengths, areas to improve aur har topic ki activity. */
function Topics({ data }) {
  const weak = data.topics.filter((t) => t.status === "weak");
  const strong = data.topics.filter((t) => t.status === "strong");
  return (
    <section className="card stack" aria-labelledby="topics-heading">
      <h2 id="topics-heading">Topics</h2>
      <p className="hint">
        Topics are your course materials, from your chat questions and quizzes.
      </p>
      <div className="insight-columns">
        <div className="stack">
          <h3>Your strengths</h3>
          {strong.length ? (
            <ul className="topic-list">
              {strong.map((t) => (
                <li key={t.name}>
                  <strong>{t.name}</strong>
                  <span className="hint">{topicReason(t)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              No strong topic yet. A quiz score of 80% or more shows here.
            </p>
          )}
        </div>
        <div className="stack">
          <h3>Areas to improve</h3>
          {weak.length ? (
            <ul className="topic-list">
              {weak.map((t) => (
                <li key={t.name}>
                  <strong>{t.name}</strong>
                  <span className="hint">{topicReason(t)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No weak topic found in this period.</p>
          )}
        </div>
      </div>
      {data.topics.length > 0 && (
        <>
          <h3>Topic activity</h3>
          <ul className="topic-list" aria-label="Topic activity">
            {data.topics.map((t) => (
              <li key={t.name}>
                <div className="row spread">
                  <span>{t.name}</span>
                  <span className="hint">{topicReason(t)}</span>
                </div>
                {t.quiz_average !== null && (
                  <div
                    className="meter"
                    role="img"
                    aria-label={`${t.name}: quiz average ${formatPercent(t.quiz_average)}`}
                  >
                    <div
                      className="meter-fill"
                      style={{ width: `${t.quiz_average}%` }}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {data.unanswered_questions > 0 && (
        <p className="hint">
          {data.unanswered_questions} question
          {data.unanswered_questions === 1 ? "" : "s"} could not be answered
          from the course material.
        </p>
      )}
    </section>
  );
}

/** FR-034: AI recommendations (BR-08 label); fail ho to error, metrics apni jagah. */
function Recommendations({ data, state, onGenerate }) {
  const recs = data.recommendations;
  const busy = state.status === "loading";
  return (
    <section className="card stack" aria-labelledby="recs-heading">
      <div className="row spread">
        <h2 id="recs-heading">AI recommendations</h2>
        <button
          type="button"
          className="secondary"
          onClick={onGenerate}
          disabled={busy}
        >
          {busy
            ? "Creating…"
            : recs
              ? "Refresh recommendations"
              : "Get recommendations"}
        </button>
      </div>
      {state.status === "error" && (
        <p className="notice error" role="alert">
          {state.message}
        </p>
      )}
      {recs ? (
        <>
          <p className="ai-label">{recs.label}</p>
          <ol className="stack">
            {recs.items.map((item) => (
              <li key={item.text}>{item.text}</li>
            ))}
          </ol>
          <p className="hint">
            Created {new Date(recs.generated_at).toLocaleString()} from{" "}
            {rangeLabel(recs.range).toLowerCase()}.
          </p>
        </>
      ) : (
        <p className="muted">
          Get study tips based on your topics, quizzes and assignments in this
          class.
        </p>
      )}
    </section>
  );
}

/** FR-032 / BR-09: assignments aur Google ka diya hua status; jo nahi mila wo "Not available". */
function Assignments({ data }) {
  let note = null;
  if (data.assignments_status === "not_available")
    note =
      "Submission status is not available from Google Classroom for this class.";
  if (data.assignments_status === "not_synced")
    note = "Assignment status appears after this class's next update.";
  return (
    <section className="card stack" aria-labelledby="assignments-heading">
      <h2 id="assignments-heading">Assignments</h2>
      {note && <p className="notice">{note}</p>}
      {data.assignments.length === 0 ? (
        <p className="muted">
          {data.assignments_status === "available"
            ? "No assignments in Google Classroom for this class."
            : "No assignments to show."}
        </p>
      ) : (
        <div className="table-scroll">
          <table className="data-table">
            <caption className="visually-hidden">
              Assignments with their Google Classroom status
            </caption>
            <thead>
              <tr>
                <th scope="col">Assignment</th>
                <th scope="col">Due</th>
                <th scope="col">Google Classroom status</th>
                <th scope="col">Grade</th>
              </tr>
            </thead>
            <tbody>
              {data.assignments.map((a, i) => {
                const href = safeMaterialLink(a.link);
                return (
                  <tr key={`${a.title}-${i}`}>
                    <td>
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {a.title}
                        </a>
                      ) : (
                        a.title
                      )}
                    </td>
                    <td>{dueText(a.due_at)}</td>
                    <td>
                      <div className="row">
                        <span>{a.state_label}</span>
                        {a.late && (
                          <span className="chip chip-warning">Late</span>
                        )}
                        {a.not_turned_in_by_due && (
                          <span className="chip chip-danger">
                            Not turned in by due date
                          </span>
                        )}
                      </div>
                    </td>
                    <td>{gradeText(a)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data.assignments_fetched_at && (
        <p className="hint">
          From Google Classroom,{" "}
          {new Date(data.assignments_fetched_at).toLocaleString()}.
        </p>
      )}
    </section>
  );
}

/**
 * M-08 Performance dashboard (UC-13, FR-031..FR-035, API-14): ek class chuno, date range chuno, aur apni
 * activity, quiz trend, topics, engagement score, assignments aur AI recommendations dekho.
 * Sirf website (extension mein nahi). Course list hidden classes chhor deti hai (`GET /api/courses`).
 * Analytics fail ho to error aur Try again; andazay wali values kabhi nahi (UC-13 exception).
 */
export default function PerformanceDashboard({
  courseId,
  onSelectCourse,
  onSignedOut,
}) {
  const [courses, setCourses] = useState({ status: "loading" });
  const [range, setRange] = useState("30d");
  const [state, setState] = useState({ status: "idle" });
  const [recState, setRecState] = useState({ status: "idle" });
  const selected =
    courseId || (courses.status === "ready" ? courses.list[0]?.id : undefined);

  /** 401 par sign in; warna error state. */
  const handleError = useCallback(
    (err, set) => {
      if (err.status === 401) {
        onSignedOut();
        return;
      }
      set({ status: "error", message: err.message });
    },
    [onSignedOut],
  );

  useEffect(() => {
    apiRequest("/api/courses")
      .then((body) => setCourses({ status: "ready", list: body.courses }))
      .catch((err) => handleError(err, setCourses));
  }, [handleError]);

  /** API-14: chuni hui class aur range ka data. */
  const load = useCallback(async () => {
    if (!selected) return;
    setState({ status: "loading" });
    setRecState({ status: "idle" });
    try {
      const data = await apiRequest(performanceUrl(selected, range));
      setState({ status: "ready", data });
    } catch (err) {
      handleError(err, setState);
    }
  }, [selected, range, handleError]);

  useEffect(() => {
    load();
  }, [load]);

  /** FR-034: recommendations banwao; nakami par sirf error, metrics wahi rehte hain. */
  const generate = async () => {
    setRecState({ status: "loading" });
    try {
      const recs = await apiRequest(
        `/api/performance/courses/${encodeURIComponent(selected)}/recommendations`,
        { method: "POST", body: { range } },
      );
      setState((current) => ({
        ...current,
        data: { ...current.data, recommendations: recs },
      }));
      setRecState({ status: "idle" });
    } catch (err) {
      handleError(err, setRecState);
    }
  };

  if (courses.status === "loading") return <LoadingCards />;
  if (courses.status === "error")
    return (
      <p className="alert" role="alert">
        {courses.message}
      </p>
    );

  const list = courses.list;
  const known = list.some((c) => c.id === selected);
  return (
    <div className="stack">
      <header className="stack">
        <h1>Performance</h1>
        <p className="muted">
          Your own activity in EDNOVA and your assignment status from Google
          Classroom, one class at a time.
        </p>
      </header>

      {list.length === 0 && !courseId ? (
        <p className="notice">
          No classes to show yet. Connect Google Classroom from the dashboard,
          or unhide a class.
        </p>
      ) : (
        <>
          <div className="row">
            <label className="field">
              <span>Class</span>
              <select
                value={selected || ""}
                onChange={(e) => onSelectCourse(e.target.value)}
              >
                {!known && selected && (
                  <option value={selected}>Selected class</option>
                )}
                {list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.section ? `${c.name}, Section ${c.section}` : c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Period</span>
              <select value={range} onChange={(e) => setRange(e.target.value)}>
                {RANGES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {(state.status === "loading" || state.status === "idle") && (
            <LoadingCards />
          )}
          {state.status === "error" && (
            <div className="notice error stack" role="alert">
              <p>{state.message}</p>
              <div>
                <button type="button" className="secondary" onClick={load}>
                  Try again
                </button>
              </div>
            </div>
          )}
          {state.status === "ready" && (
            <Results
              data={state.data}
              recState={recState}
              onGenerate={generate}
            />
          )}
        </>
      )}
    </div>
  );
}

/** Data aa jane ke baad poora dashboard. */
function Results({ data, recState, onGenerate }) {
  const score = data.engagement.score;
  return (
    <div className="stack">
      <p className="hint" aria-live="polite">
        Last updated {new Date(data.calculated_at).toLocaleString()} ·{" "}
        {rangeLabel(data.range)}
      </p>
      <div className="stat-grid">
        <StatCard label="Questions asked" value={data.questions_asked} />
        <StatCard
          label="Quizzes scored"
          value={data.quizzes_scored}
          note={
            data.quizzes_pending_self_check
              ? `${data.quizzes_pending_self_check} waiting for your self-check`
              : null
          }
        />
        <StatCard
          label="Average quiz score"
          value={formatPercent(data.average_quiz_score) ?? "–"}
          note={data.average_quiz_score === null ? "No scored quiz yet" : null}
        />
        <StatCard
          label="Engagement score"
          value={score === null ? "–" : `${score} / 100`}
          note={
            score === null
              ? "Not enough activity yet"
              : `Based on ${data.engagement.parts_used} of 3 parts`
          }
        />
      </div>
      {!data.enough_activity && (
        <div className="notice stack">
          <strong>Not enough activity yet</strong>
          <p>
            Ask at least 3 questions in this class&apos;s Chat, or finish a
            quiz, then come back to see your topics, score and recommendations.
          </p>
        </div>
      )}
      {data.enough_activity && (
        <>
          <ActivityCharts data={data} />
          <div className="insight-columns">
            <EngagementParts engagement={data.engagement} />
            <Recommendations
              data={data}
              state={recState}
              onGenerate={onGenerate}
            />
          </div>
          <Topics data={data} />
        </>
      )}
      <Assignments data={data} />
    </div>
  );
}
