import { describe, expect, it } from "vitest";
import {
  dueText,
  formatPercent,
  gradeText,
  performanceUrl,
  rangeLabel,
  shortDay,
  topicReason,
} from "./performance";

describe("performance helpers (M-08)", () => {
  it("builds the API-14 URL and range labels", () => {
    expect(performanceUrl("c 1", "7d")).toBe(
      "/api/performance/courses/c%201?range=7d",
    );
    expect(rangeLabel("all")).toBe("All time");
  });

  it("formats percents and days", () => {
    expect(formatPercent(70)).toBe("70%");
    expect(formatPercent(66.66)).toBe("66.7%");
    expect(formatPercent(null)).toBeNull();
    expect(shortDay("2026-12-26")).toMatch(/26/);
  });

  it("explains topics", () => {
    expect(
      topicReason({
        reason: "asked_often_not_tested",
        questions: 3,
        quiz_average: null,
      }),
    ).toBe("Asked 3 times, not tested yet. Try a quiz on it.");
    expect(
      topicReason({
        reason: "low_quiz_score",
        questions: 0,
        quiz_attempts: 1,
        quiz_average: 40,
      }),
    ).toBe("Quiz average 40% (1 quiz)");
    expect(
      topicReason({ reason: null, questions: 1, quiz_average: null }),
    ).toBe("Asked 1 time");
  });

  it("shows grades only when Google gives them (BR-09)", () => {
    expect(gradeText({ assigned_grade: null, max_points: 10 })).toBe(
      "Not available",
    );
    expect(gradeText({ assigned_grade: 8, max_points: 10 })).toBe("8 / 10");
    expect(gradeText({ assigned_grade: 8, max_points: null })).toBe("8");
    expect(dueText(null)).toBe("No due date");
  });
});
