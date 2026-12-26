// M-08 performance dashboard ke chhote, pure helpers (FR-031..FR-035, BR-09). Koi I/O nahi.

// UC-13 1a: date range presets (backend ke `range` values)
export const RANGES = [
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["90d", "Last 90 days"],
  ["all", "All time"],
];

/** Range ka label (jaise "Last 30 days"). */
export function rangeLabel(key) {
  return RANGES.find(([value]) => value === key)?.[1] ?? key;
}

/** API-14 ka URL (course + range). */
export function performanceUrl(courseId, range) {
  return `/api/performance/courses/${encodeURIComponent(courseId)}?range=${encodeURIComponent(range)}`;
}

/** Percent ko saaf text mein (70 -> "70%", 66.7 -> "66.7%"); na ho to null. */
export function formatPercent(value) {
  if (value === null || value === undefined) return null;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

/** "YYYY-MM-DD" (UTC din) ko chhoti tareekh ("Dec 26") mein. */
export function shortDay(isoDay) {
  const [year, month, day] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(
    undefined,
    { month: "short", day: "numeric", timeZone: "UTC" },
  );
}

/** FR-033: topic kyun weak/strong hai, saaf jumle mein. */
export function topicReason(topic) {
  if (topic.reason === "asked_often_not_tested") {
    return `Asked ${topic.questions} times, not tested yet. Try a quiz on it.`;
  }
  if (topic.quiz_average !== null && topic.quiz_average !== undefined) {
    const quizzes = `${topic.quiz_attempts} quiz${topic.quiz_attempts === 1 ? "" : "zes"}`;
    return `Quiz average ${formatPercent(topic.quiz_average)} (${quizzes})`;
  }
  return `Asked ${topic.questions} time${topic.questions === 1 ? "" : "s"}`;
}

/** FR-032 / BR-09: grade sirf jab Google de; warna "Not available". */
export function gradeText(assignment) {
  if (
    assignment.assigned_grade === null ||
    assignment.assigned_grade === undefined
  )
    return "Not available";
  const grade = assignment.assigned_grade;
  return assignment.max_points
    ? `${grade} / ${assignment.max_points}`
    : `${grade}`;
}

/** Due date ka text; na ho to "No due date". */
export function dueText(dueAt) {
  if (!dueAt) return "No due date";
  return new Date(dueAt).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}
