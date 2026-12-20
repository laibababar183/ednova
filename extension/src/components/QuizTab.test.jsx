import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveSession } from "../session";
import { installFakeChrome } from "../test-utils/fakeChrome";
import { mockFetch } from "../test-utils/fetchMock";
import { TEST_USER, renderWithSession } from "../test-utils/renderWithSession";
import QuizTab from "./QuizTab";
import { DEFAULT_AI_LABEL } from "./study/AiLabel";

const COURSE = { id: "c1", name: "Parallel and Distributed Computing" };
const BASE = "/api/courses/c1";
const SECRET_EXPLANATION = "SECRET-EXPLANATION";
const SECRET_MODEL_ANSWER = "SECRET-MODEL-ANSWER";

// Backend QuizOut answer key nahi bhejta; yahan jaan boojh kar extra fields daale hain takay popup ki
// allowlist (quizView.js) bhi test ho.
const QUIZ = {
  id: "q1",
  course_id: "c1",
  title: "MPI basics",
  topic: "MPI",
  document_id: null,
  question_type: "mixed",
  questions: [
    {
      index: 0,
      type: "mcq",
      question: "What does MPI stand for?",
      options: [
        "Message Passing Interface",
        "Multi Process Index",
        "Memory Page Indexing",
        "Main Parallel Input",
      ],
      answer_index: 0,
      explanation: SECRET_EXPLANATION,
    },
    {
      index: 1,
      type: "short_answer",
      question: "Name one MPI collective operation.",
      options: [],
      model_answer: SECRET_MODEL_ANSWER,
    },
  ],
  sources: [],
  label: DEFAULT_AI_LABEL,
  created_at: "2026-12-21T10:00:00Z",
};

/** Submit ke baad backend ka nateeja (UC-06 step 5). */
function attempt(overrides = {}) {
  return {
    id: "a1",
    quiz_id: "q1",
    course_id: "c1",
    status: "pending_self_check",
    score: 1,
    total: 2,
    label: DEFAULT_AI_LABEL,
    attempted_at: "2026-12-21T10:05:00Z",
    results: [
      {
        index: 0,
        type: "mcq",
        question: QUIZ.questions[0].question,
        options: QUIZ.questions[0].options,
        your_choice_index: 0,
        correct_index: 0,
        explanation: "MPI is the Message Passing Interface.",
        is_correct: true,
      },
      {
        index: 1,
        type: "short_answer",
        question: QUIZ.questions[1].question,
        options: [],
        your_text: "Broadcast",
        model_answer: "MPI_Bcast or MPI_Reduce",
        explanation: "",
        is_correct: null,
      },
    ],
    ...overrides,
  };
}

let chrome;
beforeEach(async () => {
  chrome = installFakeChrome();
  await saveSession({ access_token: "t", expires_in: 3600, user: TEST_USER });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("QuizTab (FR-008, UC-05, UC-06, BR-08)", () => {
  it("generates a labelled quiz without ever showing or storing the answer key", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/quizzes`]: { body: { quizzes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: {
          type: "quiz",
          status: "generated",
          quiz: QUIZ,
          label: DEFAULT_AI_LABEL,
        },
      },
    });
    const { container } = renderWithSession(
      <QuizTab course={COURSE} documents={[]} />,
    );
    await screen.findByText("No quizzes yet.");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "MPI" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Question type" }), {
      target: { value: "mixed" },
    });
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Number of questions" }),
      { target: { value: "2" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));

    expect(
      await screen.findByRole("heading", { name: "MPI basics" }),
    ).toBeTruthy();
    expect(screen.getByRole("note").textContent).toBe(DEFAULT_AI_LABEL);
    expect(screen.getByText("1. What does MPI stand for?")).toBeTruthy();
    const html = container.innerHTML;
    expect(html).not.toContain(SECRET_EXPLANATION);
    expect(html).not.toContain(SECRET_MODEL_ANSWER);
    expect(screen.queryByText(/Correct answer/)).toBeNull();
    expect(JSON.stringify(chrome.data)).not.toMatch(
      /SECRET|answer_index|model_answer/,
    );
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      type: "quiz",
      topic: "MPI",
      options: { question_type: "mixed", num_questions: 2 },
    });
  });

  it("submits answers, then shows score, correct answers and saves the self-check (UC-06)", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/quizzes`]: { body: { quizzes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: { type: "quiz", status: "generated", quiz: QUIZ },
      },
      "POST /api/quizzes/q1/attempts": { status: 201, body: attempt() },
      "POST /api/quiz-attempts/a1/self-check": {
        body: attempt({
          status: "scored",
          score: 2,
          results: attempt().results.map((r) =>
            r.index === 1 ? { ...r, is_correct: true } : r,
          ),
        }),
      },
    });
    renderWithSession(<QuizTab course={COURSE} documents={[]} />);
    await screen.findByText("No quizzes yet.");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "MPI" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    await screen.findByRole("heading", { name: "MPI basics" });

    fireEvent.click(screen.getByLabelText("Message Passing Interface"));
    fireEvent.change(
      screen.getByRole("textbox", { name: "Answer to question 2" }),
      { target: { value: "Broadcast" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit answers" }));

    expect((await screen.findByText(/Score: 1 \/ 2/)).textContent).toContain(
      "mark your short answers",
    );
    expect(
      screen.getByText("Correct answer: Message Passing Interface"),
    ).toBeTruthy();
    expect(
      screen.getByText("Model answer: MPI_Bcast or MPI_Reduce"),
    ).toBeTruthy();
    expect(
      calls.find((c) => c.path === "/api/quizzes/q1/attempts").body,
    ).toEqual({
      answers: [
        { index: 0, choice_index: 0 },
        { index: 1, text: "Broadcast" },
      ],
    });

    const save = screen.getByRole("button", { name: "Save my marks" });
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("I got it right"));
    fireEvent.click(save);
    expect(await screen.findByText("Score: 2 / 2")).toBeTruthy();
    expect(
      calls.find((c) => c.path === "/api/quiz-attempts/a1/self-check").body,
    ).toEqual({ marks: { 1: true } });
    expect(JSON.stringify(chrome.data)).not.toMatch(/MPI_Bcast|correct_index/);
  });

  it("opens a saved quiz from the list without the answer key", async () => {
    mockFetch({
      [`GET ${BASE}/quizzes`]: {
        body: {
          quizzes: [
            {
              id: "q1",
              title: "MPI basics",
              topic: "MPI",
              question_type: "mixed",
              question_count: 2,
              attempt_count: 1,
              best_score: 1,
              created_at: "2026-12-21T10:00:00Z",
            },
          ],
        },
      },
      "GET /api/quizzes/q1": { body: QUIZ },
    });
    const { container } = renderWithSession(
      <QuizTab course={COURSE} documents={[]} />,
    );
    expect(await screen.findByText("2 questions · best 1/2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /MPI basics/ }));
    expect(await screen.findByText("1. What does MPI stand for?")).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/SECRET/);
    fireEvent.click(screen.getByRole("button", { name: "← All quizzes" }));
    expect(
      await screen.findByRole("heading", { name: "Saved quizzes" }),
    ).toBeTruthy();
  });

  it("can build a quiz from one document (UC-05 2a)", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/quizzes`]: { body: { quizzes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: { type: "quiz", status: "generated", quiz: QUIZ },
      },
    });
    renderWithSession(
      <QuizTab
        course={COURSE}
        documents={[{ id: "d1", title: "Lecture 7.pdf" }]}
      />,
    );
    await screen.findByText("No quizzes yet.");
    fireEvent.click(screen.getByLabelText("One document"));
    fireEvent.change(screen.getByRole("combobox", { name: "Document" }), {
      target: { value: "d1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    await screen.findByRole("heading", { name: "MPI basics" });
    expect(calls.find((c) => c.method === "POST").body.document_id).toBe("d1");
  });

  it("shows the backend message when there is not enough material", async () => {
    mockFetch({
      [`GET ${BASE}/quizzes`]: { body: { quizzes: [] } },
      [`POST ${BASE}/study-tools`]: {
        body: {
          type: "quiz",
          status: "insufficient_course_content",
          message:
            "There isn't enough indexed material in this course for that topic yet.",
        },
      },
    });
    renderWithSession(<QuizTab course={COURSE} documents={[]} />);
    await screen.findByText("No quizzes yet.");
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "cooking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "isn't enough indexed material",
    );
    expect(screen.queryByRole("button", { name: "Submit answers" })).toBeNull();
  });

  it("asks for a topic before calling the backend and shows backend errors", async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/quizzes`]: { body: { quizzes: [] } },
      [`POST ${BASE}/study-tools`]: {
        status: 502,
        body: {
          error: "ai_unavailable",
          message: "The AI assistant is not responding. Please try again.",
        },
      },
    });
    renderWithSession(<QuizTab course={COURSE} documents={[]} />);
    await screen.findByText("No quizzes yet.");
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter a topic or choose a document.",
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    fireEvent.change(screen.getByRole("textbox", { name: "Topic" }), {
      target: { value: "MPI" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("not responding"),
    );
  });
});
