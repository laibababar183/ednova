"""Performance dashboard API shapes (M-08: FR-031..FR-035, UC-13, API-14, BR-08, BR-09).

Every value comes from EDNOVA's own records or from what Google Classroom returned. A missing input is
`None` with `available: false`, never a made-up number (BR-09, UT-09).
"""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.study import AI_LABEL

PerformanceRange = Literal["7d", "30d", "90d", "all"]
# UC-13 1a: date range presets -> din (all = poori history)
RANGE_DAYS: dict[str, int | None] = {"7d": 7, "30d": 30, "90d": 90, "all": None}


class ActivityPoint(BaseModel):
    """Chart ka ek hissa: ek din (7/30 din) ya ek hafta (90 din / all) ki activity."""

    start: str  # YYYY-MM-DD (UTC)
    questions: int
    quiz_attempts: int


class QuizPoint(BaseModel):
    """Quiz trend ka ek point: ek scored attempt ka percent."""

    attempted_at: datetime
    percent: float
    topic: str


class TopicOut(BaseModel):
    """FR-033: ek topic (material ka naam) aur us par activity."""

    name: str
    questions: int
    quiz_attempts: int
    quiz_average: float | None
    status: Literal["weak", "strong", "neutral"]
    reason: Literal["low_quiz_score", "asked_often_not_tested", "high_quiz_score"] | None = None


class ScorePart(BaseModel):
    """FR-035: engagement score ka ek hissa; data na ho to value None aur available false (UT-09)."""

    key: Literal["chat", "quiz", "assignments"]
    label: str
    weight: float
    value: float | None
    available: bool
    detail: str


class EngagementOut(BaseModel):
    """FR-035: per-course engagement score (TBD-07 weights, project team assumption)."""

    score: int | None
    parts: list[ScorePart]
    parts_used: int
    weights_version: str


class AssignmentOut(BaseModel):
    """FR-032: assignment aur Google ka diya hua submission status (BR-09: sirf jo Google de)."""

    title: str
    link: str | None
    due_at: datetime | None
    submission_available: bool
    state: str | None  # Google ka asli state (TURNED_IN, CREATED, ...)
    state_label: str  # wahi state parhne layak shakal mein; na ho to "Not available"
    late: bool
    not_turned_in_by_due: bool
    assigned_grade: float | None
    max_points: float | None


class RecommendationItem(BaseModel):
    """FR-034: ek recommendation aur wo topic/assignment jis ki taraf ishara hai."""

    text: str
    refers_to: str


class RecommendationsOut(BaseModel):
    """FR-034: Groq recommendations (BR-08 label ke saath), kab aur kis range ke liye bani."""

    items: list[RecommendationItem]
    generated_at: datetime
    range: PerformanceRange
    label: str = AI_LABEL


class PerformanceOut(BaseModel):
    """API-14 jawab: metrics, topics, engagement score, assignments aur aakhri recommendations."""

    course_id: str
    range: PerformanceRange
    range_start: datetime | None
    calculated_at: datetime
    enough_activity: bool
    questions_asked: int
    unanswered_questions: int
    quizzes_scored: int
    quizzes_pending_self_check: int
    average_quiz_score: float | None
    activity_bucket: Literal["day", "week"]
    activity: list[ActivityPoint]
    quiz_trend: list[QuizPoint]
    topics: list[TopicOut]
    engagement: EngagementOut
    assignments_status: Literal["available", "not_available", "not_synced"]
    assignments_fetched_at: datetime | None
    assignments: list[AssignmentOut]
    recommendations: RecommendationsOut | None


class RecommendationRequest(BaseModel):
    """FR-034 request: kis date range ki activity par recommendations banen."""

    model_config = ConfigDict(extra="forbid")

    range: PerformanceRange = "30d"
