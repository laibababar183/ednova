import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import QuizPanel from "./QuizPanel";

const LABEL =
  "AI-generated supplementary study aid. Check it against your course materials.";
const QUIZ = {
  id: "q1",
  course_id: "c1",
  title: "MVC basics",
  topic: "MVC",
  document_id: null,
  question_type: "mixed",
  questions: [
    {
      index: 0,
      type: "mcq",
      question: "What does MVC separate?",
      options: ["Concerns", "Databases", "Networks", "Threads"],
    },
    {
      index: 1,
      type: "short_answer",
      question: "Name one drawback of layers.",
      options: [],
    },
  ],
  sources: [],
  label: LABEL,
  created_at: "2026-12-01T10:00:00Z",
};

/** Attempt ka fake jawab. */
function attempt(overrides = {}) {
  return {
    id: "a1",
    quiz_id: "q1",
    course_id: "c1",
    status: "pending_self_check",
    score: 1,
    total: 2,
    label: LABEL,
    attempted_at: "2026-12-01T10:05:00Z",
    results: [
      {
        index: 0,
        type: "mcq",
        question: "What does MVC separate?",
        options: QUIZ.questions[0].options,
        your_choice_index: 0,
        correct_index: 0,
        explanation: "It separates concerns.",
        is_correct: true,
      },
      {
        index: 1,
        type: "short_answer",
        question: "Name one drawback of layers.",
        options: [],
        your_text: "It is slower",
        model_answer: "Performance overhead",
        explanation: "",
        is_correct: null,
      },
    ],
    ...overrides,
  };
}

const BASE_ROUTES = {
  "GET /api/courses/c1/quizzes": { body: { quizzes: [] } },
};

beforeEach(() => {
  window.localStorage.clear();
  setToken("jwt-abc");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("QuizPanel (FR-008, UC-05, UC-06, BR-08)", () => {
  it("generates a labelled quiz, scores it and saves the self-check", async () => {
    const { calls } = mockFetch({
      ...BASE_ROUTES,
      "POST /api/courses/c1/study-tools": {
        body: { type: "quiz", status: "generated", quiz: QUIZ, label: LABEL },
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
    render(<QuizPanel courseId="c1" documents={[]} onSignedOut={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Topic"), {
      target: { value: "MVC" },
    });
    fireEvent.change(screen.getByLabelText("Question type"), {
      target: { value: "mixed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));

    expect(await screen.findByText("MVC basics")).toBeTruthy();
    expect(screen.getByText(LABEL)).toBeTruthy();
    const generate = calls.find(
      (c) => c.path === "/api/courses/c1/study-tools",
    );
    expect(generate.body).toEqual({
      type: "quiz",
      topic: "MVC",
      options: { question_type: "mixed", num_questions: 5 },
    });

    fireEvent.click(screen.getByLabelText("Concerns"));
    fireEvent.change(screen.getByLabelText("Answer to question 2"), {
      target: { value: "It is slower" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit answers" }));

    expect(await screen.findByText(/Score: 1 \/ 2/)).toBeTruthy();
    expect(screen.getByText("Model answer: Performance overhead")).toBeTruthy();
    const submit = calls.find((c) => c.path === "/api/quizzes/q1/attempts");
    expect(submit.body).toEqual({
      answers: [
        { index: 0, choice_index: 0 },
        { index: 1, text: "It is slower" },
      ],
    });

    const save = screen.getByRole("button", { name: "Save my marks" });
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("Yes"));
    fireEvent.click(save);
    expect(await screen.findByText(/Score: 2 \/ 2/)).toBeTruthy();
    expect(
      calls.find((c) => c.path === "/api/quiz-attempts/a1/self-check").body,
    ).toEqual({ marks: { 1: true } });
  });

  it("shows the backend message when there is not enough material", async () => {
    mockFetch({
      ...BASE_ROUTES,
      "POST /api/courses/c1/study-tools": {
        body: {
          type: "quiz",
          status: "insufficient_course_content",
          message: "There isn't enough indexed material in this course.",
          label: LABEL,
        },
      },
    });
    render(<QuizPanel courseId="c1" documents={[]} onSignedOut={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Topic"), {
      target: { value: "cooking" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    expect(
      await screen.findByText(
        "There isn't enough indexed material in this course.",
      ),
    ).toBeTruthy();
  });

  it("can generate from one document (UC-05 2a)", async () => {
    const { calls } = mockFetch({
      ...BASE_ROUTES,
      "POST /api/courses/c1/study-tools": {
        body: { type: "quiz", status: "generated", quiz: QUIZ, label: LABEL },
      },
    });
    render(
      <QuizPanel
        courseId="c1"
        documents={[{ id: "d1", title: "Week5.pdf" }]}
        onSignedOut={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("One document"));
    fireEvent.change(screen.getByLabelText("Document"), {
      target: { value: "d1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    await screen.findByText("MVC basics");
    expect(calls.find((c) => c.method === "POST").body.document_id).toBe("d1");
  });

  it("asks for a topic before calling the backend", async () => {
    const { calls } = mockFetch(BASE_ROUTES);
    render(<QuizPanel courseId="c1" documents={[]} onSignedOut={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Generate quiz" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter a topic or choose a document.",
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("opens a saved quiz from the list", async () => {
    mockFetch({
      "GET /api/courses/c1/quizzes": {
        body: {
          quizzes: [
            {
              id: "q1",
              title: "MVC basics",
              topic: "MVC",
              question_type: "mixed",
              question_count: 2,
              attempt_count: 1,
              best_score: 1,
              created_at: "2026-12-01T10:00:00Z",
            },
          ],
        },
      },
      "GET /api/quizzes/q1": { body: QUIZ },
    });
    render(<QuizPanel courseId="c1" documents={[]} onSignedOut={vi.fn()} />);
    expect(await screen.findByText("2 questions · best 1/2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "MVC basics" }));
    await waitFor(() =>
      expect(screen.getByText("What does MVC separate?")).toBeTruthy(),
    );
  });
});
