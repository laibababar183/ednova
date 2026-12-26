import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@/lib/auth";
import { mockFetch } from "@/test-utils/fetchMock";
import PerformanceDashboard from "./PerformanceDashboard";

const COURSES = [
  { id: "c1", name: "Software Testing", section: "6-B" },
  { id: "c2", name: "Algorithms", section: null },
];

const PARTS = [
  {
    key: "chat",
    label: "Chat activity",
    weight: 0.3,
    value: 100,
    available: true,
    detail: "12 questions asked",
  },
  {
    key: "quiz",
    label: "Quiz performance",
    weight: 0.4,
    value: null,
    available: false,
    detail: "No scored quiz in this period",
  },
  {
    key: "assignments",
    label: "Assignment completion",
    weight: 0.3,
    value: 50,
    available: true,
    detail: "1 of 2 due assignments turned in",
  },
];

/** API-14 jaisa jawab (kaafi activity ke saath); overrides se badla ja sakta hai. */
function perf(overrides = {}) {
  return {
    course_id: "c1",
    range: "30d",
    range_start: "2026-11-27T00:00:00Z",
    calculated_at: "2026-12-26T10:00:00Z",
    enough_activity: true,
    questions_asked: 12,
    unanswered_questions: 2,
    quizzes_scored: 0,
    quizzes_pending_self_check: 1,
    average_quiz_score: null,
    activity_bucket: "day",
    activity: [
      { start: "2026-12-24", questions: 5, quiz_attempts: 0 },
      { start: "2026-12-25", questions: 0, quiz_attempts: 0 },
      { start: "2026-12-26", questions: 7, quiz_attempts: 1 },
    ],
    quiz_trend: [],
    topics: [
      {
        name: "Design Patterns",
        questions: 4,
        quiz_attempts: 0,
        quiz_average: null,
        status: "weak",
        reason: "asked_often_not_tested",
      },
      {
        name: "MVC",
        questions: 1,
        quiz_attempts: 2,
        quiz_average: 90,
        status: "strong",
        reason: "high_quiz_score",
      },
    ],
    engagement: {
      score: 75,
      parts: PARTS,
      parts_used: 2,
      weights_version: "v",
    },
    assignments_status: "available",
    assignments_fetched_at: "2026-12-26T09:00:00Z",
    assignments: [
      {
        title: "Essay 2",
        link: "https://classroom.google.com/c/1/a/2/details",
        due_at: "2026-12-20T23:59:00Z",
        submission_available: true,
        state: "CREATED",
        state_label: "Created",
        late: false,
        not_turned_in_by_due: true,
        assigned_grade: null,
        max_points: 10,
      },
      {
        title: "Lab 1",
        link: "javascript:alert(1)",
        due_at: null,
        submission_available: true,
        state: "RETURNED",
        state_label: "Returned",
        late: true,
        not_turned_in_by_due: false,
        assigned_grade: 8,
        max_points: 10,
      },
    ],
    recommendations: null,
    ...overrides,
  };
}

/** Dashboard render karta hai; callbacks spies. */
function renderDashboard(props = {}) {
  const onSelectCourse = vi.fn();
  const onSignedOut = vi.fn();
  render(
    <PerformanceDashboard
      courseId="c1"
      onSelectCourse={onSelectCourse}
      onSignedOut={onSignedOut}
      {...props}
    />,
  );
  return { onSelectCourse, onSignedOut };
}

/** fetch calls ke poore URLs (query string ke saath). */
function fetchedUrls() {
  return globalThis.fetch.mock.calls.map(([url]) => url);
}

describe("PerformanceDashboard (M-08, UC-13)", () => {
  beforeEach(() => setToken("jwt-1"));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("shows metrics, engagement parts, topics and last-updated time (FT-10)", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
    });
    renderDashboard();

    expect(await screen.findByText("75 / 100")).toBeTruthy();
    expect(screen.getByText("Based on 2 of 3 parts")).toBeTruthy();
    expect(screen.getByText(/Last updated/)).toBeTruthy();
    expect(screen.getByText("1 waiting for your self-check")).toBeTruthy();
    // UT-09: missing hissa "Missing", koi number nahi
    const engagement = screen
      .getByRole("heading", { name: "Engagement score" })
      .closest("section");
    expect(within(engagement).getByText("Missing")).toBeTruthy();
    expect(
      within(engagement).getByText("No scored quiz in this period"),
    ).toBeTruthy();
    expect(
      within(engagement).getByRole("img", {
        name: "Chat activity: 100 out of 100",
      }),
    ).toBeTruthy();
    // FR-033
    expect(
      screen.getAllByText("Asked 4 times, not tested yet. Try a quiz on it."),
    ).toHaveLength(2); // areas to improve + topic activity
    const topics = screen
      .getByRole("heading", { name: "Topics" })
      .closest("section");
    expect(
      within(topics).getByRole("heading", { name: "Your strengths" }),
    ).toBeTruthy();
    expect(
      within(topics).getByText(
        "2 questions could not be answered from the course material.",
      ),
    ).toBeTruthy();
    // chart: label, har bar ka tooltip, aur data table
    expect(
      screen.getByRole("img", {
        name: "Questions asked per day, last 30 days",
      }),
    ).toBeTruthy();
    expect(screen.getAllByTestId("chart-bar")).toHaveLength(3);
    expect(screen.getByText("No scored quiz in this period.")).toBeTruthy();
    expect(fetchedUrls()).toContain(
      "http://localhost:8000/api/performance/courses/c1?range=30d",
    );
  });

  it("shows Google's status, late and 'Not turned in by due date', and grades only from Google (BR-09)", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
    });
    renderDashboard();

    const table = await screen.findByRole("table", {
      name: "Assignments with their Google Classroom status",
    });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]).getByText("Created")).toBeTruthy();
    expect(within(rows[1]).getByText("Not turned in by due date")).toBeTruthy();
    expect(within(rows[1]).getByText("Not available")).toBeTruthy();
    expect(within(rows[1]).queryByText("Missing")).toBeNull();
    const link = within(rows[1]).getByRole("link", { name: "Essay 2" });
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(rows[2]).getByText("Returned")).toBeTruthy();
    expect(within(rows[2]).getByText("Late")).toBeTruthy();
    expect(within(rows[2]).getByText("8 / 10")).toBeTruthy();
    expect(within(rows[2]).queryByRole("link")).toBeNull(); // unsafe link nahi dikhta
    expect(within(rows[2]).getByText("No due date")).toBeTruthy();
  });

  it("says when Google gives no submission status", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": {
        body: perf({ assignments_status: "not_available", assignments: [] }),
      },
    });
    renderDashboard();
    expect(
      await screen.findByText(
        "Submission status is not available from Google Classroom for this class.",
      ),
    ).toBeTruthy();
  });

  it("shows 'Not enough activity yet' without score, charts or recommendations", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": {
        body: perf({
          enough_activity: false,
          questions_asked: 1,
          topics: [],
          engagement: { score: null, parts: PARTS, parts_used: 2 },
        }),
      },
    });
    renderDashboard();
    expect(
      await screen.findByText("Not enough activity yet", {
        selector: "strong",
      }),
    ).toBeTruthy();
    expect(
      screen.getAllByText("–", { selector: ".stat-value" }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Topics" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Get recommendations" }),
    ).toBeNull();
    expect(screen.queryAllByTestId("chart-bar")).toHaveLength(0);
    expect(screen.getByRole("heading", { name: "Assignments" })).toBeTruthy();
  });

  it("changes the date range and the class (UC-13 1a)", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
    });
    const { onSelectCourse } = renderDashboard();
    await screen.findByText("75 / 100");

    fireEvent.change(screen.getByLabelText("Period"), {
      target: { value: "7d" },
    });
    await waitFor(() =>
      expect(fetchedUrls()).toContain(
        "http://localhost:8000/api/performance/courses/c1?range=7d",
      ),
    );
    const classSelect = screen.getByLabelText("Class");
    expect(
      within(classSelect).getByRole("option", {
        name: "Software Testing, Section 6-B",
      }),
    ).toBeTruthy();
    fireEvent.change(classSelect, { target: { value: "c2" } });
    expect(onSelectCourse).toHaveBeenCalledWith("c2");
  });

  it("picks the first visible class when none is chosen", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
    });
    renderDashboard({ courseId: null });
    await screen.findByText("75 / 100");
    expect(fetchedUrls()[0]).toBe("http://localhost:8000/api/courses"); // hidden classes nahi mangi
  });

  it("shows an error with Try again instead of estimated values", async () => {
    let calls = 0;
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": () => {
        calls += 1;
        return calls === 1
          ? {
              status: 500,
              body: { error: "internal", message: "Something went wrong." },
            }
          : { body: perf() };
      },
    });
    renderDashboard();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("75 / 100")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("75 / 100")).toBeTruthy();
  });

  it("shows the hidden-class message from the server", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c9": {
        status: 409,
        body: {
          error: "course_hidden",
          message: "Unhide this class to see its performance.",
        },
      },
    });
    renderDashboard({ courseId: "c9" });
    expect(
      await screen.findByText("Unhide this class to see its performance."),
    ).toBeTruthy();
  });

  it("creates labelled AI recommendations (FR-034, BR-08)", async () => {
    const { calls } = mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
      "POST /api/performance/courses/c1/recommendations": {
        body: {
          items: [
            {
              text: "Take a quiz on Design Patterns.",
              refers_to: "Design Patterns",
            },
          ],
          generated_at: "2026-12-26T10:05:00Z",
          range: "30d",
          label:
            "AI-generated supplementary study aid. Check it against your course materials.",
        },
      },
    });
    renderDashboard();
    fireEvent.click(
      await screen.findByRole("button", { name: "Get recommendations" }),
    );
    expect(
      await screen.findByText("Take a quiz on Design Patterns."),
    ).toBeTruthy();
    expect(
      screen.getByText(/AI-generated supplementary study aid/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Refresh recommendations" }),
    ).toBeTruthy();
    expect(calls.find((c) => c.method === "POST").body).toEqual({
      range: "30d",
    });
  });

  it("keeps the metrics when recommendations fail", async () => {
    mockFetch({
      "GET /api/courses": { body: { courses: COURSES } },
      "GET /api/performance/courses/c1": { body: perf() },
      "POST /api/performance/courses/c1/recommendations": {
        status: 502,
        body: {
          error: "ai_unavailable",
          message:
            "Recommendations are not available right now. Please try again.",
        },
      },
    });
    renderDashboard();
    fireEvent.click(
      await screen.findByRole("button", { name: "Get recommendations" }),
    );
    expect(
      await screen.findByText(
        "Recommendations are not available right now. Please try again.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("75 / 100")).toBeTruthy();
  });

  it("sends the user to sign in on 401", async () => {
    mockFetch({
      "GET /api/courses": {
        status: 401,
        body: { error: "unauthorized", message: "Please sign in." },
      },
    });
    const { onSignedOut } = renderDashboard();
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });

  it("explains when there are no classes", async () => {
    mockFetch({ "GET /api/courses": { body: { courses: [] } } });
    renderDashboard({ courseId: null });
    expect(await screen.findByText(/No classes to show yet/)).toBeTruthy();
  });
});
