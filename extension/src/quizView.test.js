import { describe, expect, it } from "vitest";
import { toQuizView } from "./quizView";

describe("toQuizView (FR-008: answer key never reaches the popup)", () => {
  it("keeps only the fields a student may see", () => {
    const view = toQuizView({
      id: "q1",
      course_id: "c1",
      title: "MPI",
      question_type: "mixed",
      label: "AI label",
      sources: [],
      answer_key: [1],
      questions: [
        {
          index: 0,
          type: "mcq",
          question: "Q?",
          options: ["a", "b"],
          answer_index: 1,
          explanation: "x",
        },
        {
          index: 1,
          type: "short_answer",
          question: "S?",
          model_answer: "secret",
        },
      ],
    });
    expect(view).toEqual({
      id: "q1",
      title: "MPI",
      question_type: "mixed",
      sources: [],
      label: "AI label",
      questions: [
        { index: 0, type: "mcq", question: "Q?", options: ["a", "b"] },
        { index: 1, type: "short_answer", question: "S?", options: [] },
      ],
    });
  });
});
