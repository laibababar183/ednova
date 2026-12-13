"""Course schemas (API-05, FR-003, FR-005, FR-012, SRS 4.4 Course entity)."""

from datetime import datetime

from pydantic import BaseModel


class CourseOut(BaseModel):
    """Course ki info jo website/extension ko milti hai; sync_status M-03 update karega (FR-012)."""

    id: str
    gcr_course_id: str
    name: str
    section: str | None = None
    alternate_link: str | None = None
    sync_status: str
    last_synced_at: datetime | None = None


class CourseListResponse(BaseModel):
    """API-05 ka jawab: user ke courses."""

    courses: list[CourseOut]


def course_out(course: dict) -> CourseOut:
    """MongoDB course document ko CourseOut mein badalta hai."""
    return CourseOut(
        id=str(course["_id"]),
        gcr_course_id=course["gcr_course_id"],
        name=course["name"],
        section=course.get("section"),
        alternate_link=course.get("alternate_link"),
        sync_status=course.get("sync_status", "pending"),
        last_synced_at=course.get("last_synced_at"),
    )
