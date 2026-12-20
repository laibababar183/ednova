import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "../api";
import { toQuizView } from "../quizView";
import { useSession } from "../session-context";
import Sources from "./Sources";
import AiLabel from "./study/AiLabel";
import TargetPicker, { EMPTY_TARGET, targetBody } from "./study/TargetPicker";

const QUESTION_TYPES = [
  ["mcq", "Multiple choice"],
  ["short_answer", "Short answer"],
  ["mixed", "Mixed"],
];

/** UC-06: quiz ke sawal (answer key ke baghair); MCQ radio, short answer text box; submit par jawab. */
function QuizForm({ quiz, onSubmit, submitting }) {
  const [answers, setAnswers] = useState({});

  /** Sirf diye gaye jawab bhejta hai (chhora hua sawal ghalat ginta hai). */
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
      <ol className="plain-list stack">
        {quiz.questions.map((q) => (
          <li key={q.index} className="card stack quiz-question">
            <p>
              {q.index + 1}. {q.question}
            </p>
            {q.type === "mcq" ? (
              q.options.map((option, i) => (
                <label key={i} className="option">
                  <input
                    type="radio"
                    name={`q-${q.index}`}
                    checked={answers[q.index] === String(i)}
                    onChange={() =>
                      setAnswers((prev) => ({ ...prev, [q.index]: String(i) }))
                    }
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
                onChange={(e) =>
                  setAnswers((prev) => ({ ...prev, [q.index]: e.target.value }))
                }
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

/** UC-06 step 5: submit ke baad score, sahi jawab aur explanation; short answers ka self-check. */
function AttemptResult({ attempt, onSelfCheck, saving }) {
  const [marks, setMarks] = useState({});
  const pending = attempt.results.filter((r) => r.is_correct === null);
  return (
    <div className="stack">
      <p className="score" role="status">
        Score: {attempt.score} / {attempt.total}
        {attempt.status === "pending_self_check" &&
          " (mark your short answers below)"}
      </p>
      <ol className="plain-list stack">
        {attempt.results.map((r) => (
          <li key={r.index} className="card stack">
            <p>
              {r.index + 1}. {r.question}
            </p>
            {r.type === "mcq" ? (
              <>
                <p>
                  Your answer:{" "}
                  {r.your_choice_index === null
                    ? "not answered"
                    : r.options[r.your_choice_index]}
                </p>
                <p>Correct answer: {r.options[r.correct_index]}</p>
              </>
            ) : (
              <>
                <p>Your answer: {r.your_text || "not answered"}</p>
                <p>Model answer: {r.model_answer}</p>
              </>
            )}
            {r.is_correct !== null && (
              <p className={r.is_correct ? "ok-text" : "error-text"}>
                {r.is_correct ? "Correct" : "Incorrect"}
              </p>
            )}
            {r.is_correct === null && (
              <div
                className="row"
                role="radiogroup"
                aria-label={`Was answer ${r.index + 1} correct?`}
              >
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
                    {value ? "I got it right" : "I got it wrong"}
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
          disabled={saving || pending.some((r) => marks[r.index] === undefined)}
          onClick={() => onSelfCheck(marks)}
        >
          {saving ? "Saving…" : "Save my marks"}
        </button>
      )}
    </div>
  );
}

/**
 * Quiz tab (FR-008, UC-05, UC-06, Figure 4.17 scene 5): topic ya document se quiz banwana (API-08),
 * saved quizzes kholna, submit karna aur nateeja. Answer key submit se pehle kabhi popup tak nahi aati
 * (backend nahi bhejta, aur popup sirf allowlist fields rakhta hai: quizView.js). Kuch bhi chrome.storage
 * mein save nahi hota.
 */
export default function QuizTab({ course, documents }) {
  const { handleError } = useSession();
  const [target, setTarget] = useState(EMPTY_TARGET);
  const [questionType, setQuestionType] = useState("mcq");
  const [count, setCount] = useState(5);
  const [quizzes, setQuizzes] = useState(null);
  const [quiz, setQuiz] = useState(null);
  const [attempt, setAttempt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const [error, setError] = useState(null);

  /** Error dikhata hai (401 popup sambhalta hai). */
  const showError = useCallback(
    (err) => {
      const text = handleError(err);
      if (text) setError(text);
    },
    [handleError],
  );

  /** Saved quizzes laata hai. */
  const loadQuizzes = useCallback(async () => {
    try {
      const data = await apiRequest(`/api/courses/${course.id}/quizzes`);
      setQuizzes(data.quizzes);
    } catch (err) {
      showError(err);
    }
  }, [course.id, showError]);

  useEffect(() => {
    loadQuizzes();
  }, [loadQuizzes]);

  /** API-08: quiz banwata hai. */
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
        body: {
          type: "quiz",
          ...part,
          options: {
            question_type: questionType,
            num_questions: Number(count),
          },
        },
      });
      if (result.status === "generated" && result.quiz) {
        setQuiz(toQuizView(result.quiz));
        setAttempt(null);
        loadQuizzes();
      }
      setMessage(result.message ?? null);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  /** Saved quiz kholta hai (GET /api/quizzes/{id}, answer key ke baghair). */
  async function openQuiz(id) {
    setError(null);
    setMessage(null);
    try {
      setQuiz(toQuizView(await apiRequest(`/api/quizzes/${id}`)));
      setAttempt(null);
    } catch (err) {
      showError(err);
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
      showError(err);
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
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  /** Quiz band kar ke list par wapas. */
  function closeQuiz() {
    setQuiz(null);
    setAttempt(null);
    setError(null);
  }

  if (quiz) {
    return (
      <section className="stack">
        <button type="button" className="link" onClick={closeQuiz}>
          ← All quizzes
        </button>
        <h2>{quiz.title}</h2>
        <AiLabel text={attempt?.label || quiz.label} />
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        {attempt ? (
          <AttemptResult
            attempt={attempt}
            onSelfCheck={selfCheck}
            saving={busy}
          />
        ) : (
          <QuizForm
            key={quiz.id}
            quiz={quiz}
            onSubmit={submit}
            submitting={busy}
          />
        )}
        <Sources sources={quiz.sources} />
      </section>
    );
  }

  return (
    <section className="stack">
      <form className="stack card" onSubmit={generate}>
        <h2>Generate practice quiz</h2>
        <TargetPicker
          idPrefix="quiz"
          value={target}
          onChange={setTarget}
          documents={documents}
        />
        <div className="row">
          <select
            aria-label="Question type"
            value={questionType}
            onChange={(e) => setQuestionType(e.target.value)}
          >
            {QUESTION_TYPES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <input
            type="number"
            aria-label="Number of questions"
            min={1}
            max={15}
            value={count}
            onChange={(e) => setCount(e.target.value)}
          />
        </div>
        <button type="submit" disabled={busy}>
          {busy ? "Generating…" : "Generate quiz"}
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
          {quizzes === null && (
            <button type="button" className="secondary" onClick={loadQuizzes}>
              Try again
            </button>
          )}
        </div>
      )}
      <h2>Saved quizzes</h2>
      {quizzes === null && !error && (
        <p className="loading" role="status">
          Loading quizzes…
        </p>
      )}
      {quizzes?.length === 0 && <p className="muted">No quizzes yet.</p>}
      {quizzes?.length > 0 && (
        <ul className="plain-list stack">
          {quizzes.map((q) => (
            <li key={q.id}>
              <button
                type="button"
                className="course-button"
                onClick={() => openQuiz(q.id)}
              >
                <span className="course-name">{q.title}</span>
                <span className="muted">
                  {q.question_count} questions
                  {q.best_score !== null &&
                    ` · best ${q.best_score}/${q.question_count}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
