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

const QUESTION_TYPES = [
  ["mcq", "Multiple choice"],
  ["short_answer", "Short answer"],
  ["mixed", "Mixed"],
];

/** UC-06: quiz ke sawal; MCQ radio buttons, short answer text box. */
function QuizForm({ quiz, onSubmit, submitting }) {
  const [answers, setAnswers] = useState({});

  /** Ek sawal ka jawab set karta hai. */
  function setAnswer(index, value) {
    setAnswers((prev) => ({ ...prev, [index]: value }));
  }

  /** Submit: sirf diye gaye jawab bheje jate hain (chhora hua sawal ghalat ginta hai). */
  function submit(event) {
    event.preventDefault();
    const payload = quiz.questions
      .filter((q) => answers[q.index] !== undefined && answers[q.index] !== "")
      .map((q) =>
        q.type === "mcq"
          ? { index: q.index, choice_index: Number(answers[q.index]) }
          : { index: q.index, text: answers[q.index] },
      );
    onSubmit(payload);
  }

  return (
    <form className="stack" onSubmit={submit}>
      <ol className="stack quiz-questions">
        {quiz.questions.map((q) => (
          <li key={q.index} className="card stack">
            <p>{q.question}</p>
            {q.type === "mcq" ? (
              q.options.map((option, i) => (
                <label key={option} className="option">
                  <input
                    type="radio"
                    name={`q-${q.index}`}
                    value={i}
                    checked={answers[q.index] === String(i)}
                    onChange={() => setAnswer(q.index, String(i))}
                  />{" "}
                  {option}
                </label>
              ))
            ) : (
              <textarea
                aria-label={`Answer to question ${q.index + 1}`}
                rows={2}
                maxLength={2000}
                value={answers[q.index] ?? ""}
                onChange={(e) => setAnswer(q.index, e.target.value)}
              />
            )}
          </li>
        ))}
      </ol>
      <button type="submit" disabled={submitting}>
        {submitting ? "Submitting…" : "Submit answers"}
      </button>
    </form>
  );
}

/** UC-06 step 5: score, sahi jawab, explanation; short answers ka self-check. */
function AttemptResult({ attempt, onSelfCheck, checking }) {
  const [marks, setMarks] = useState({});
  const pending = attempt.results.filter((r) => r.is_correct === null);
  return (
    <div className="stack">
      <p className="score">
        Score: {attempt.score} / {attempt.total}
        {attempt.status === "pending_self_check" &&
          " (check your short answers below)"}
      </p>
      <ol className="stack">
        {attempt.results.map((r) => (
          <li key={r.index} className="card stack">
            <p>{r.question}</p>
            {r.type === "mcq" ? (
              <p>
                Your answer:{" "}
                {r.your_choice_index === null
                  ? "not answered"
                  : r.options[r.your_choice_index]}
                {" · "}Correct: {r.options[r.correct_index]}
              </p>
            ) : (
              <>
                <p>Your answer: {r.your_text ?? "not answered"}</p>
                <p>Model answer: {r.model_answer}</p>
              </>
            )}
            {r.is_correct !== null && (
              <p className={r.is_correct ? "ok" : "alert"}>
                {r.is_correct ? "Correct" : "Incorrect"}
              </p>
            )}
            {r.is_correct === null && (
              <div className="row">
                <span>Was your answer correct?</span>
                {[true, false].map((value) => (
                  <label key={String(value)}>
                    <input
                      type="radio"
                      name={`mark-${r.index}`}
                      checked={marks[r.index] === value}
                      onChange={() =>
                        setMarks((prev) => ({ ...prev, [r.index]: value }))
                      }
                    />{" "}
                    {value ? "Yes" : "No"}
                  </label>
                ))}
              </div>
            )}
            {r.explanation && <p className="muted">{r.explanation}</p>}
          </li>
        ))}
      </ol>
      {pending.length > 0 && (
        <button
          type="button"
          disabled={
            checking || pending.some((r) => marks[r.index] === undefined)
          }
          onClick={() => onSelfCheck(marks)}
        >
          {checking ? "Saving…" : "Save my marks"}
        </button>
      )}
      <AiLabel text={attempt.label} />
    </div>
  );
}

/**
 * Quiz tab (FR-008, UC-05, UC-06): topic ya document se quiz banana, saved quizzes kholna,
 * submit karna aur score dekhna. Har quiz par BR-08 label.
 */
export default function QuizPanel({ courseId, documents, onSignedOut }) {
  const [target, setTarget] = useState(EMPTY_TARGET);
  const [questionType, setQuestionType] = useState("mcq");
  const [count, setCount] = useState(5);
  const [quizzes, setQuizzes] = useState([]);
  const [quiz, setQuiz] = useState(null);
  const [attempt, setAttempt] = useState(null);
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

  /** Saved quizzes ki list. */
  const loadQuizzes = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/courses/${courseId}/quizzes`);
      setQuizzes(data.quizzes);
    } catch (err) {
      handleError(err);
    }
  }, [courseId, handleError]);

  useEffect(() => {
    loadQuizzes();
  }, [loadQuizzes]);

  /** API-08: quiz generate karta hai; material na ho to backend ka message dikhata hai. */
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
        body: {
          type: "quiz",
          ...targetPart,
          options: {
            question_type: questionType,
            num_questions: Number(count),
          },
        },
      });
      if (result.status === "generated") {
        setQuiz(result.quiz);
        setAttempt(null);
        setMessage(result.message);
        loadQuizzes();
      } else {
        setMessage(result.message);
      }
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  /** Saved quiz kholta hai (answers ke baghair). */
  async function openQuiz(id) {
    setError(null);
    try {
      setQuiz(await apiRequest(`/api/quizzes/${id}`));
      setAttempt(null);
      setMessage(null);
    } catch (err) {
      handleError(err);
    }
  }

  /** UC-06: attempt submit. */
  async function submit(answers) {
    setBusy(true);
    setError(null);
    try {
      setAttempt(
        await apiRequest(`/api/quizzes/${quiz.id}/attempts`, {
          method: "POST",
          body: { answers },
        }),
      );
      loadQuizzes();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  /** Short answers ka self-check save karta hai. */
  async function selfCheck(marks) {
    setBusy(true);
    setError(null);
    try {
      setAttempt(
        await apiRequest(`/api/quiz-attempts/${attempt.id}/self-check`, {
          method: "POST",
          body: { marks },
        }),
      );
      loadQuizzes();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <form className="card stack study-form" onSubmit={generate}>
        <h3>Generate a practice quiz</h3>
        <TargetPicker
          idPrefix="quiz"
          value={target}
          onChange={setTarget}
          documents={documents}
        />
        <div className="row">
          <div className="field">
            <label htmlFor="quiz-type">Question type</label>
            <select
              id="quiz-type"
              value={questionType}
              onChange={(e) => setQuestionType(e.target.value)}
            >
              {QUESTION_TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="quiz-count">Questions</label>
            <input
              id="quiz-count"
              type="number"
              min={1}
              max={15}
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
          </div>
        </div>
        <button type="submit" disabled={busy}>
          {busy && !quiz ? "Generating…" : "Generate quiz"}
        </button>
      </form>

      {message && <p className="muted">{message}</p>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}

      {quiz && (
        <section className="stack" aria-label="Quiz">
          <h3>{quiz.title}</h3>
          <AiLabel text={quiz.label} />
          {attempt ? (
            <AttemptResult
              attempt={attempt}
              onSelfCheck={selfCheck}
              checking={busy}
            />
          ) : (
            <QuizForm
              key={quiz.id}
              quiz={quiz}
              onSubmit={submit}
              submitting={busy}
            />
          )}
          <SourceList sources={quiz.sources} />
        </section>
      )}

      <section className="stack" aria-label="Saved quizzes">
        <h3>Saved quizzes</h3>
        {quizzes.length === 0 ? (
          <p className="muted">No quizzes yet.</p>
        ) : (
          <ul className="plain-list">
            {quizzes.map((q) => (
              <li key={q.id} className="row spread">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => openQuiz(q.id)}
                >
                  {q.title}
                </button>
                <span className="muted">
                  {q.question_count} questions
                  {q.best_score !== null &&
                    ` · best ${q.best_score}/${q.question_count}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
