"""Student performance insights for one course (M-08: FR-031..FR-035, UC-13, Algorithm 4, BR-08, BR-09).

Everything except recommendations is a database calculation over the signed-in student's own records
for the selected course (NFR-05): chat questions (`chat_messages`), scored quiz attempts
(`quiz_attempts`) and the assignment status Google returned during sync (`assignments`, FR-032).

Decided with the user (CLAUDE.md, M-08):
- Topic = material name: a quiz counts for the document it was made from (else its typed topic); a chat
  answer counts once, for its top source document.
- Weak = quiz average below 60%, or 3+ questions on a topic with no quiz yet. Strong = 80% or more.
- Engagement score (TBD-07, project team assumption, supervisor approval pending): chat 30%, quiz 40%,
  assignments 30%. A missing part is never given a value; the other weights are re-scaled (UT-09).
- Enough activity = 3+ chat questions or 1+ scored quiz; otherwise no score, topics or recommendations.
- Recommendations (FR-034) are a separate Groq call on aggregates only; failure keeps the metrics.
"""

import logging
from collections import defaultdict
from datetime import datetime, timedelta

from pymongo import ReturnDocument
from pymongo.database import Database

from app.ai import performance as prompts
from app.core.db import as_utc, utcnow
from app.core.errors import AppError, ServiceNotConfigured
from app.integrations.llm import LLMClient, LLMError
from app.models.performance import (
    RANGE_DAYS,
    ActivityPoint,
    AssignmentOut,
    EngagementOut,
    PerformanceOut,
    QuizPoint,
    RecommendationItem,
    RecommendationsOut,
    ScorePart,
    TopicOut,
)
from app.services.account_deletion import DeletionContext, DeletionStep, register_data_step
from app.services.assignment_sync import ASSIGNMENTS_AVAILABLE, ASSIGNMENTS_NOT_AVAILABLE

logger = logging.getLogger("ednova")

# TBD-07: project team assumption (supervisor approval pending). Weights change -> version badlein.
WEIGHTS = {"chat": 0.30, "quiz": 0.40, "assignments": 0.30}
WEIGHTS_VERSION = "tbd07-assumption-2026-12-26"
CHAT_FULL_MARKS_QUESTIONS = 10  # range mein 10 ya zyada sawal = 100
WEAK_BELOW_PERCENT = 60.0
STRONG_FROM_PERCENT = 80.0
ASKED_OFTEN_QUESTIONS = 3
ENOUGH_QUESTIONS = 3
ENOUGH_SCORED_QUIZZES = 1
MAX_TOPICS = 20
DONE_STATES = {"TURNED_IN", "RETURNED"}
# FR-032: Google ka state jaisa hai, sirf parhne layak shakal mein
STATE_LABELS = {
    "NEW": "New",
    "CREATED": "Created",
    "TURNED_IN": "Turned in",
    "RETURNED": "Returned",
    "RECLAIMED_BY_STUDENT": "Reclaimed by student",
}
NOT_AVAILABLE = "Not available"


def _hidden_error() -> AppError:
    """Hide class: hidden course ka dashboard nahi (sync bhi band hai)."""
    return AppError(409, "course_hidden", "Unhide this class to see its performance.")


def _ai_error() -> AppError:
    """FR-034: Groq fail; metrics apni jagah rehte hain."""
    return AppError(502, "ai_unavailable", "Recommendations are not available right now. Please try again.")


def _range_start(range_key: str, now: datetime) -> datetime | None:
    """UC-13 1a: range ka shuru (UTC din ki shuruaat se); 'all' ho to None."""
    days = RANGE_DAYS[range_key]
    if days is None:
        return None
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return today - timedelta(days=days - 1)


def _in_range(field: str, start: datetime | None) -> dict:
    """Mongo filter: field range ke andar (start None ho to koi had nahi)."""
    return {field: {"$gte": start}} if start is not None else {}


def _topic_key(name: str) -> str:
    """Topic ka milan: chhote huroof aur faltu spaces ke baghair."""
    return " ".join(name.split()).lower()


def state_label(state: str | None) -> str:
    """FR-032: Google ka submission state parhne layak; na ho to 'Not available' (BR-09)."""
    if not state:
        return NOT_AVAILABLE
    return STATE_LABELS.get(state, state.replace("_", " ").capitalize())


# ---------------------------------------------------------------- FR-031 aggregation


def _chat_activity(db: Database, user_id, course_id, start: datetime | None) -> dict:
    """FR-031: sawalon ki ginti, jawab na mil sakne wale sawal, aur har jawab ka top source (topic)."""
    base = {"user_id": user_id, "course_id": course_id, **_in_range("created_at", start)}
    question_times = [
        as_utc(m["created_at"]) for m in db.chat_messages.find({**base, "role": "user"}, {"created_at": 1})
    ]
    unanswered = db.chat_messages.count_documents(
        {**base, "role": "assistant", "status": "insufficient_course_content"}
    )
    topics: list[str] = []
    for message in db.chat_messages.find({**base, "role": "assistant", "status": "answered"}, {"sources": 1}):
        sources = [s for s in message.get("sources") or [] if (s.get("title") or "").strip()]
        if sources:
            top = min(sources, key=lambda s: s.get("index", 0))
            topics.append(top["title"].strip())
    return {"question_times": question_times, "unanswered": unanswered, "topics": topics}


def _quiz_activity(db: Database, user_id, course_id, start: datetime | None) -> dict:
    """FR-031: scored attempts (percent + topic) aur self-check ke muntazir attempts ki ginti."""
    base = {"user_id": user_id, "course_id": course_id, **_in_range("attempted_at", start)}
    pending = db.quiz_attempts.count_documents({**base, "status": "pending_self_check"})
    attempts = list(db.quiz_attempts.find({**base, "status": "scored", "total": {"$gt": 0}}).sort("attempted_at", 1))
    quizzes = {
        q["_id"]: q
        for q in db.quizzes.find(
            {"_id": {"$in": [a["quiz_id"] for a in attempts]}, "user_id": user_id}, {"document_id": 1, "topic": 1}
        )
    }
    doc_ids = [q["document_id"] for q in quizzes.values() if q.get("document_id")]
    doc_titles = {
        d["_id"]: (d.get("title") or "").strip()
        for d in db.documents.find({"_id": {"$in": doc_ids}, "course_id": course_id}, {"title": 1})
    }
    scored = []
    for attempt in attempts:
        quiz = quizzes.get(attempt["quiz_id"], {})
        topic = doc_titles.get(quiz.get("document_id")) or (quiz.get("topic") or "").strip()
        topic = topic or (attempt.get("topic") or "").strip() or "Quiz"
        percent = round(100.0 * attempt["score"] / attempt["total"], 1)
        scored.append({"at": as_utc(attempt["attempted_at"]), "percent": percent, "topic": topic})
    return {"scored": scored, "pending": pending}


def _activity_series(
    question_times: list[datetime], quiz_times: list[datetime], start: datetime | None, now: datetime
) -> tuple[str, list[ActivityPoint]]:
    """Chart ke liye din ya hafte ke hisaab se ginti; khali din/hafte bhi (0) shamil."""
    bucket = "day" if start is not None and (now - start).days < 31 else "week"
    all_times = question_times + quiz_times
    if not all_times and start is None:
        return bucket, []
    first = start or min(all_times)
    first_day = first.replace(hour=0, minute=0, second=0, microsecond=0)
    step = timedelta(days=1 if bucket == "day" else 7)
    if bucket == "week":
        first_day -= timedelta(days=first_day.weekday())  # hafta Monday se

    def index(moment: datetime) -> int:
        """Waqt kis bucket mein aata hai."""
        return int((moment - first_day) / step)

    count = index(now) + 1
    questions = [0] * count
    quizzes = [0] * count
    for moment in question_times:
        if 0 <= index(moment) < count:
            questions[index(moment)] += 1
    for moment in quiz_times:
        if 0 <= index(moment) < count:
            quizzes[index(moment)] += 1
    points = [
        ActivityPoint(start=(first_day + step * i).date().isoformat(), questions=questions[i], quiz_attempts=quizzes[i])
        for i in range(count)
    ]
    return bucket, points


# ---------------------------------------------------------------- FR-033 weak topics


def detect_topics(chat_topics: list[str], scored: list[dict]) -> list[TopicOut]:
    """FR-033 / Algorithm 4 step 4: har topic ke sawal aur quiz average se weak / strong / neutral."""
    names: dict[str, str] = {}
    questions: dict[str, int] = defaultdict(int)
    percents: dict[str, list[float]] = defaultdict(list)
    for name in chat_topics:
        key = _topic_key(name)
        names.setdefault(key, name)
        questions[key] += 1
    for attempt in scored:
        key = _topic_key(attempt["topic"])
        names.setdefault(key, attempt["topic"])
        percents[key].append(attempt["percent"])

    topics: list[TopicOut] = []
    for key, name in names.items():
        values = percents.get(key, [])
        average = round(sum(values) / len(values), 1) if values else None
        status, reason = "neutral", None
        if average is not None and average < WEAK_BELOW_PERCENT:
            status, reason = "weak", "low_quiz_score"
        elif average is None and questions[key] >= ASKED_OFTEN_QUESTIONS:
            status, reason = "weak", "asked_often_not_tested"
        elif average is not None and average >= STRONG_FROM_PERCENT:
            status, reason = "strong", "high_quiz_score"
        topics.append(
            TopicOut(
                name=name,
                questions=questions[key],
                quiz_attempts=len(values),
                quiz_average=average,
                status=status,
                reason=reason,
            )
        )
    topics.sort(key=lambda t: (-(t.questions + t.quiz_attempts), t.name.lower()))
    return topics[:MAX_TOPICS]


# ---------------------------------------------------------------- FR-032 assignments


def _assignments(db: Database, course: dict, now: datetime) -> list[dict]:
    """FR-032: saved assignments; aane wale pehle, phir guzre hue (naye pehle), phir bina due date wale."""
    rows = []
    for row in db.assignments.find({"course_id": course["_id"], "user_id": course["user_id"]}):
        due = as_utc(row["due_at"]) if row.get("due_at") else None
        available = bool(row.get("submission_available"))
        state = row.get("state") if available else None
        rows.append(
            {
                "title": row.get("title") or "Assignment",
                "link": row.get("link"),
                "due_at": due,
                "submission_available": available,
                "state": state,
                "state_label": state_label(state),
                "late": bool(row.get("late")) if available else False,
                "not_turned_in_by_due": bool(available and due and due < now and state not in DONE_STATES),
                "assigned_grade": row.get("assigned_grade") if available else None,
                "max_points": row.get("max_points"),
            }
        )

    def order(row: dict) -> tuple:
        """Sort: upcoming (jaldi wala pehle), past (naya pehle), phir due date ke baghair."""
        due = row["due_at"]
        if due is None:
            return (2, 0.0, row["title"].lower())
        if due >= now:
            return (0, due.timestamp(), row["title"].lower())
        return (1, -due.timestamp(), row["title"].lower())

    return sorted(rows, key=order)


def _assignments_status(course: dict) -> str:
    """Course ka assignment data: available / not_available / not_synced (abhi tak mangwaya hi nahi)."""
    status = course.get("assignments_status")
    if status in (ASSIGNMENTS_AVAILABLE, ASSIGNMENTS_NOT_AVAILABLE):
        return status
    return "not_synced"


# ---------------------------------------------------------------- FR-035 engagement score


def engagement_score(
    questions: int,
    scored: list[dict],
    assignments: list[dict],
    assignments_status: str,
    start: datetime | None,
    now: datetime,
    enough_activity: bool,
) -> EngagementOut:
    """FR-035 / Algorithm 4 step 5: weighted score; missing hissa kabhi ghar ke number se nahi bharta (UT-09)."""
    chat_value = float(min(100, round(100 * questions / CHAT_FULL_MARKS_QUESTIONS)))
    parts = [
        ScorePart(
            key="chat",
            label="Chat activity",
            weight=WEIGHTS["chat"],
            value=chat_value,
            available=True,
            detail=f"{questions} question{'s' if questions != 1 else ''} asked",
        )
    ]
    if scored:
        average = round(sum(a["percent"] for a in scored) / len(scored), 1)
        parts.append(
            ScorePart(
                key="quiz",
                label="Quiz performance",
                weight=WEIGHTS["quiz"],
                value=average,
                available=True,
                detail=f"Average of {len(scored)} scored quiz{'zes' if len(scored) != 1 else ''}",
            )
        )
    else:
        parts.append(
            ScorePart(
                key="quiz",
                label="Quiz performance",
                weight=WEIGHTS["quiz"],
                value=None,
                available=False,
                detail="No scored quiz in this period",
            )
        )

    due = [
        a
        for a in assignments
        if a["submission_available"] and a["due_at"] and a["due_at"] < now and (start is None or a["due_at"] >= start)
    ]
    if assignments_status != ASSIGNMENTS_AVAILABLE:
        reason = (
            "Not available from Google Classroom"
            if assignments_status == ASSIGNMENTS_NOT_AVAILABLE
            else ("Assignment status not synced yet")
        )
        parts.append(_missing_assignments(reason))
    elif not due:
        parts.append(_missing_assignments("No assignment was due in this period"))
    else:
        done = sum(1 for a in due if a["state"] in DONE_STATES)
        parts.append(
            ScorePart(
                key="assignments",
                label="Assignment completion",
                weight=WEIGHTS["assignments"],
                value=round(100.0 * done / len(due), 1),
                available=True,
                detail=f"{done} of {len(due)} due assignment{'s' if len(due) != 1 else ''} turned in",
            )
        )

    used = [p for p in parts if p.available]
    score = None
    if enough_activity and used:
        total_weight = sum(p.weight for p in used)
        score = round(sum(p.weight * (p.value or 0.0) for p in used) / total_weight)
    return EngagementOut(score=score, parts=parts, parts_used=len(used), weights_version=WEIGHTS_VERSION)


def _missing_assignments(reason: str) -> ScorePart:
    """Assignment hissa jab data na ho: value None, wajah saaf (BR-09)."""
    return ScorePart(
        key="assignments",
        label="Assignment completion",
        weight=WEIGHTS["assignments"],
        value=None,
        available=False,
        detail=reason,
    )


# ---------------------------------------------------------------- API-14


def check_visible(course: dict) -> None:
    """Hide class: hidden course par 409."""
    if course.get("hidden"):
        raise _hidden_error()


def _recommendations_out(snapshot: dict | None) -> RecommendationsOut | None:
    """Snapshot mein saved aakhri recommendations (agar hain)."""
    saved = (snapshot or {}).get("recommendations")
    if not saved:
        return None
    return RecommendationsOut(
        items=[RecommendationItem(**item) for item in saved["items"]],
        generated_at=as_utc(saved["generated_at"]),
        range=saved["range"],
    )


def compute(db: Database, course: dict, range_key: str) -> PerformanceOut:
    """Algorithm 4 steps 1-5 aur 7: ek course ke metrics (sirf database), phir snapshot save.

    `course` pehle `get_owned_course` se aaya ho (NFR-05).
    """
    check_visible(course)
    now = utcnow()
    start = _range_start(range_key, now)
    user_id, course_id = course["user_id"], course["_id"]

    chat = _chat_activity(db, user_id, course_id, start)
    quiz = _quiz_activity(db, user_id, course_id, start)
    questions = len(chat["question_times"])
    scored = quiz["scored"]
    enough = questions >= ENOUGH_QUESTIONS or len(scored) >= ENOUGH_SCORED_QUIZZES
    bucket, activity = _activity_series(chat["question_times"], [a["at"] for a in scored], start, now)
    assignments_status = _assignments_status(course)
    assignments = _assignments(db, course, now)
    engagement = engagement_score(questions, scored, assignments, assignments_status, start, now, enough)
    topics = detect_topics(chat["topics"], scored) if enough else []

    snapshot = db.performance_snapshots.find_one_and_update(
        {"user_id": user_id, "course_id": course_id},
        {
            "$set": {
                "engagement_score": engagement.score,
                "component_metrics": [p.model_dump() for p in engagement.parts],
                "weights_version": WEIGHTS_VERSION,
                "range": range_key,
                "calculated_at": now,
            }
        },
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    fetched = course.get("assignments_fetched_at")
    return PerformanceOut(
        course_id=str(course_id),
        range=range_key,
        range_start=start,
        calculated_at=now,
        enough_activity=enough,
        questions_asked=questions,
        unanswered_questions=chat["unanswered"],
        quizzes_scored=len(scored),
        quizzes_pending_self_check=quiz["pending"],
        average_quiz_score=round(sum(a["percent"] for a in scored) / len(scored), 1) if scored else None,
        activity_bucket=bucket,
        activity=activity,
        quiz_trend=[QuizPoint(attempted_at=a["at"], percent=a["percent"], topic=a["topic"]) for a in scored],
        topics=topics,
        engagement=engagement,
        assignments_status=assignments_status,
        assignments_fetched_at=as_utc(fetched) if fetched else None,
        assignments=[AssignmentOut(**a) for a in assignments],
        recommendations=_recommendations_out(snapshot),
    )


# ---------------------------------------------------------------- FR-034 recommendations


def recommend(db: Database, llm: LLMClient | None, course: dict, range_key: str) -> RecommendationsOut:
    """FR-034 / Algorithm 4 step 6: aggregates par Groq recommendations; snapshot par save.

    Kam activity par 409 aur koi LLM call nahi. Groq fail ho to 502; metrics aur purani recommendations
    nahi mitteen (FR-034 acceptance).
    """
    performance = compute(db, course, range_key)
    if not performance.enough_activity:
        raise AppError(409, "not_enough_activity", "There is not enough activity in this period for recommendations.")
    if llm is None:
        raise ServiceNotConfigured("groq")
    summary = prompts.build_summary(performance.model_dump())
    names = prompts.allowed_names(summary)
    if not names:
        raise AppError(409, "not_enough_activity", "There is not enough activity in this period for recommendations.")
    system, turns = prompts.recommendation_prompt(course.get("name", "this course"), range_key, summary)
    try:
        raw = llm.complete_json(system, turns, max_tokens=800)
    except LLMError as exc:
        logger.warning("Recommendations failed for course %s: %s", course["_id"], exc.kind)
        raise _ai_error() from exc
    items = prompts.validate_recommendations(raw, names)
    if not items:
        raise AppError(502, "ai_invalid_output", "The AI could not create usable recommendations. Please try again.")
    now = utcnow()
    saved = {"items": items, "generated_at": now, "range": range_key}
    db.performance_snapshots.update_one(
        {"user_id": course["user_id"], "course_id": course["_id"]}, {"$set": {"recommendations": saved}}, upsert=True
    )
    return RecommendationsOut(items=[RecommendationItem(**i) for i in items], generated_at=now, range=range_key)


def delete_performance_data(ctx: DeletionContext) -> None:
    """FR-004: user ke performance snapshots (score, metrics, recommendations) mitata hai."""
    ctx.db.performance_snapshots.delete_many({"user_id": ctx.user_id})


register_data_step(DeletionStep("performance", delete_performance_data))
