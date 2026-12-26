"""Assignment deadlines and the student's own submission status from Google Classroom (FR-032, BR-09, M-08).

Runs inside the course sync (Algorithm 4 step 3), reusing the courseWork list the knowledge-base sync
already fetched. Only what Google returns is stored: the submission `state`, `late` and `assignedGrade`
(grade only when Google gives it). Nothing is guessed (BR-09).

A failed submissions call never fails the knowledge-base sync (BR-05 is about indexing):
- Google refuses submissions for the course (403/404): the course is marked "not_available" and old
  submission data is cleared, so nothing stale is shown as current.
- A temporary error (quota, 5xx, network): the previous data and its `fetched_at` are kept.
"""

import logging
from datetime import UTC, datetime

from pymongo.database import Database

from app.core.db import utcnow
from app.integrations.google_client import GoogleClient, GoogleError

logger = logging.getLogger("ednova")

ASSIGNMENTS_AVAILABLE = "available"
ASSIGNMENTS_NOT_AVAILABLE = "not_available"
# Google ne submissions dene se inkar kiya (scope nahi, course mein teacher, course nahi mila)
_REFUSED_KINDS = {"forbidden", "not_found"}


def due_at(item: dict) -> datetime | None:
    """courseWork ka `dueDate` + `dueTime` (Google ke mutabiq UTC) datetime mein; due date na ho to None.

    `dueTime` na ho to din ka aakhri minute (23:59 UTC) liya jata hai. Ghalat date ho to None.
    """
    date = item.get("dueDate") or {}
    if not all(date.get(k) for k in ("year", "month", "day")):
        return None
    time = item.get("dueTime")
    hours, minutes = (time.get("hours", 0), time.get("minutes", 0)) if time is not None else (23, 59)
    try:
        return datetime(date["year"], date["month"], date["day"], hours, minutes, tzinfo=UTC)
    except (TypeError, ValueError):
        return None


def _grade(value: object) -> float | None:
    """`assignedGrade` sirf jab Google number de; warna None (BR-09: andaza nahi)."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def refresh_assignments(
    db: Database, google: GoogleClient, access_token: str, course: dict, coursework: list[dict]
) -> str:
    """FR-032: course ke published assignments aur student ki submissions save karta hai.

    Returns: course ka assignment data status (`available` / `not_available`), ya purana status jab
    Google ka temporary error ho.
    """
    course_id = course["_id"]
    now = utcnow()
    published = [w for w in coursework if w.get("id") and w.get("state", "PUBLISHED") == "PUBLISHED"]
    try:
        submissions = google.list_my_submissions(access_token, course["gcr_course_id"])
        status = ASSIGNMENTS_AVAILABLE
    except GoogleError as exc:
        if exc.kind not in _REFUSED_KINDS:
            logger.warning("Assignment status refresh skipped for course %s: %s", course_id, exc.kind)
            return course.get("assignments_status") or ASSIGNMENTS_NOT_AVAILABLE
        submissions, status = [], ASSIGNMENTS_NOT_AVAILABLE

    by_work = {str(s.get("courseWorkId")): s for s in submissions if s.get("courseWorkId")}
    current_ids = []
    for work in published:
        work_id = str(work["id"])
        current_ids.append(work_id)
        submission = by_work.get(work_id)
        fields = {
            "user_id": course["user_id"],
            "title": (work.get("title") or "").strip() or "Assignment",
            "link": work.get("alternateLink"),
            "work_type": work.get("workType"),
            "max_points": _grade(work.get("maxPoints")),
            "due_at": due_at(work),
            "submission_available": submission is not None,
            "state": submission.get("state") if submission else None,
            "late": bool(submission.get("late")) if submission else False,
            "assigned_grade": _grade(submission.get("assignedGrade")) if submission else None,
            "fetched_at": now,
        }
        db.assignments.update_one({"course_id": course_id, "coursework_id": work_id}, {"$set": fields}, upsert=True)
    db.assignments.delete_many({"course_id": course_id, "coursework_id": {"$nin": current_ids}})
    db.courses.update_one({"_id": course_id}, {"$set": {"assignments_status": status, "assignments_fetched_at": now}})
    return status
