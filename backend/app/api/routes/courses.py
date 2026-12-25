"""Course endpoints (API-05, FR-003, FR-005, BR-02) aur Hide class (user-approved addition)."""

from fastapi import APIRouter

from app.core.deps import CurrentUser, DbDep
from app.models.course import CourseListResponse, CourseOut, CourseUpdate, CourseVisibilityUpdate, course_out
from app.models.sync import SyncStatus
from app.services import course_service

router = APIRouter(prefix="/api/courses", tags=["courses"])


@router.get("")
def list_courses(
    user: CurrentUser, db: DbDep, status: SyncStatus | None = None, include_hidden: bool = False
) -> CourseListResponse:
    """API-05: signed-in user ke enrolled courses aur unka sync status (website aur extension dono).

    Hidden classes default mein nahi aatin; `include_hidden=true` par sab, `hidden` flag ke saath.
    """
    courses = course_service.list_user_courses(db, user["_id"], status, include_hidden)
    return _course_list(db, courses)


@router.post("/visibility")
def update_visibility(body: CourseVisibilityUpdate, user: CurrentUser, db: DbDep) -> CourseListResponse:
    """Hide class: list se kai classes ek saath hide/unhide; jawab mein saare courses (hidden bhi)."""
    course_service.set_courses_visibility(db, user["_id"], body.hide, body.show)
    return _course_list(db, course_service.list_user_courses(db, user["_id"], include_hidden=True))


def _course_list(db: DbDep, courses: list[dict]) -> CourseListResponse:
    """Courses ko materials ki ginti ke saath API jawab mein badalta hai."""
    counts = course_service.indexed_material_counts(db, [c["_id"] for c in courses])
    return CourseListResponse(courses=[course_out(c, counts.get(c["_id"], 0)) for c in courses])


@router.get("/{course_id}")
def get_course(course_id: str, user: CurrentUser, db: DbDep) -> CourseOut:
    """Ek course ki detail; sirf course ka maalik dekh sakta hai (BR-02, NFR-05)."""
    course = course_service.get_owned_course(db, user["_id"], course_id)
    counts = course_service.indexed_material_counts(db, [course["_id"]])
    return course_out(course, counts.get(course["_id"], 0))


@router.patch("/{course_id}")
def update_course(course_id: str, body: CourseUpdate, user: CurrentUser, db: DbDep) -> CourseOut:
    """Hide class: ek class hide ya unhide; sirf course ka maalik (BR-02, NFR-05). Indexed data nahi mitta."""
    course = course_service.set_course_hidden(db, user["_id"], course_id, body.hidden)
    counts = course_service.indexed_material_counts(db, [course["_id"]])
    return course_out(course, counts.get(course["_id"], 0))
