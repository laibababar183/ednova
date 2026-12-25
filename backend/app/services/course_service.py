"""Course import from Google Classroom and course ownership checks (FR-003, FR-005, BR-02, NFR-05)."""

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.integrations.google_client import GoogleClient, GoogleError
from app.services.google_tokens import get_valid_access_token


def import_courses(db: Database, settings: Settings, client: GoogleClient, user_id: ObjectId) -> int:
    """FR-003: Classroom se user ke active courses laakar save karta hai aur unki ginti deta hai.

    Jo course ab Classroom mein nahi milta (user nikal gaya) wo 'inactive' ho jata hai, takay
    unauthorized course na dikhe (BR-02). Google error par AppError (502/409) uthta hai.
    """
    access_token = get_valid_access_token(db, settings, client, user_id)
    try:
        courses = client.list_courses(access_token)
    except GoogleError as exc:
        if exc.kind == "forbidden":
            raise AppError(
                403, "google_scope_missing", "EDNOVA cannot read your Classroom courses. Please reconnect Google."
            ) from exc
        if exc.kind == "rate_limited":
            raise AppError(429, "google_quota_exceeded", "Google Classroom is busy. Please try again later.") from exc
        raise AppError(502, "google_unavailable", "Google is not responding. Please try again.") from exc

    now = utcnow()
    seen_ids: list[str] = []
    for course in courses:
        gcr_id = str(course.get("id", ""))
        if not gcr_id:
            continue
        seen_ids.append(gcr_id)
        db.courses.update_one(
            {"user_id": user_id, "gcr_course_id": gcr_id},
            {
                "$set": {
                    "name": course.get("name") or "Untitled course",
                    "section": course.get("section"),
                    "alternate_link": course.get("alternateLink"),
                    "status": "active",
                    "updated_at": now,
                },
                "$setOnInsert": {"sync_status": "pending", "last_synced_at": None, "created_at": now},
            },
            upsert=True,
        )
    db.courses.update_many(
        {"user_id": user_id, "gcr_course_id": {"$nin": seen_ids}, "status": "active"},
        {"$set": {"status": "inactive", "updated_at": now}},
    )
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"courses_fetched_at": now}})
    return len(seen_ids)


def list_user_courses(
    db: Database, user_id: ObjectId, sync_status: str | None = None, include_hidden: bool = False
) -> list[dict]:
    """FR-005: sirf isi user ke active courses, naam ke hisaab se; sync_status se filter ho sakta hai.

    Hide class (user-approved addition): hidden courses default mein nahi aate (dashboard ki main list,
    sidebar, extension); `include_hidden=True` par sab aate hain (dashboard ka "Hidden classes", Settings).
    """
    query: dict = {"user_id": user_id, "status": "active"}
    if sync_status:
        query["sync_status"] = sync_status
    if not include_hidden:
        query["hidden"] = {"$ne": True}
    return list(db.courses.find(query).sort("name", 1))


def set_course_hidden(db: Database, user_id: ObjectId, course_id: str, hidden: bool) -> dict:
    """Ek class hide/unhide karta hai; sirf maalik (NFR-05, BR-02). Indexed data nahi mitta.

    Setting isi user ke course record par hai, is liye kisi aur user ko nazar nahi aati.
    """
    course = get_owned_course(db, user_id, course_id)
    _apply_hidden(db, user_id, [course["_id"]], hidden)
    return db.courses.find_one({"_id": course["_id"]})


def set_courses_visibility(db: Database, user_id: ObjectId, hide: list[str], show: list[str]) -> None:
    """Kai classes ek saath hide/unhide (Settings ki list). Pehle saare IDs check hote hain (NFR-05):
    ek bhi course is user ka na ho to kuch nahi badalta. Ek hi ID dono liston mein ho to 400.
    """
    if set(hide) & set(show):
        raise AppError(400, "validation_error", "A class cannot be hidden and shown at the same time.")
    hide_ids = [get_owned_course(db, user_id, cid)["_id"] for cid in hide]
    show_ids = [get_owned_course(db, user_id, cid)["_id"] for cid in show]
    _apply_hidden(db, user_id, hide_ids, True)
    _apply_hidden(db, user_id, show_ids, False)


def _apply_hidden(db: Database, user_id: ObjectId, course_ids: list[ObjectId], hidden: bool) -> None:
    """Courses par `hidden` likhta hai. Hidden course ka sync scheduler chhor deta hai; unhide ke baad wo
    agle scheduler cycle mein phir sync hota hai (us ka aakhri attempt purana ho chuka ho to foran)."""
    if not course_ids:
        return
    update = {"hidden": True, "hidden_at": utcnow()} if hidden else {"hidden": False, "hidden_at": None}
    db.courses.update_many({"_id": {"$in": course_ids}, "user_id": user_id}, {"$set": update})


def indexed_material_counts(db: Database, course_ids: list[ObjectId]) -> dict[ObjectId, int]:
    """Har course ke indexed documents ki ginti, ek aggregation mein (FR-027 course list; CON-04: ginti backend par)."""
    if not course_ids:
        return {}
    rows = db.documents.aggregate(
        [
            {"$match": {"course_id": {"$in": course_ids}, "status": "indexed"}},
            {"$group": {"_id": "$course_id", "count": {"$sum": 1}}},
        ]
    )
    return {row["_id"]: row["count"] for row in rows}


def get_owned_course(db: Database, user_id: ObjectId, course_id: str) -> dict:
    """Course tabhi deta hai jab wo isi user ka ho (BRT-02, NFR-05, SEC-02); warna 404/403.

    M-01 (chat) aur M-03 (sync) bhi course access ke liye yahi function use karenge.
    """
    try:
        object_id = ObjectId(course_id)
    except InvalidId as exc:
        raise AppError(404, "course_not_found", "Course not found.") from exc
    course = db.courses.find_one({"_id": object_id, "user_id": user_id, "status": "active"})
    if course is None:
        raise AppError(403, "course_access_denied", "You do not have access to this course.")
    return course
