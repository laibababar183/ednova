"""M-08 step 2: assignment deadlines and the student's own submission status (FR-032, BR-09, BR-05, FR-004).

Offline: mongomock + FakeGoogleClient. Submissions come from `courseWork/-/studentSubmissions?userId=me`.
"""

from datetime import UTC, datetime

from pymongo.database import Database

from app.core.config import Settings
from app.integrations.google_client import GoogleError
from app.services.account_deletion import DeletionContext
from app.services.assignment_sync import due_at
from app.services.sync_service import delete_knowledge_base
from tests.fakes import FakeGoogleClient, FakeVectorStore
from tests.test_sync_service import GCR, add_course, add_user, sync


def work(item_id: str, title: str, due: dict | None = None, time: dict | None = None, state: str = "PUBLISHED") -> dict:
    """Classroom courseWork jaisa dict (due date/time ke saath ya baghair)."""
    item = {"id": item_id, "title": title, "updateTime": "t1", "state": state, "alternateLink": f"https://c/{item_id}"}
    if due:
        item["dueDate"] = due
    if time is not None:
        item["dueTime"] = time
    item["maxPoints"] = 10
    return item


def submission(work_id: str, state: str, late: bool = False, grade=None) -> dict:
    """studentSubmission jaisa dict; grade sirf tab jab Google de."""
    item = {"id": f"s-{work_id}", "courseWorkId": work_id, "state": state, "late": late}
    if grade is not None:
        item["assignedGrade"] = grade
    return item


def stored(db: Database) -> dict[str, dict]:
    """Saved assignments, coursework ID ke hisaab se."""
    return {a["coursework_id"]: a for a in db.assignments.find()}


def test_due_at_uses_google_date_and_utc_time() -> None:
    """dueDate + dueTime UTC mein; time na ho to 23:59; date na ho ya ghalat ho to None."""
    assert due_at(work("w", "A", {"year": 2026, "month": 12, "day": 20}, {"hours": 9, "minutes": 30})) == datetime(
        2026, 12, 20, 9, 30, tzinfo=UTC
    )
    assert due_at(work("w", "A", {"year": 2026, "month": 12, "day": 20})) == datetime(2026, 12, 20, 23, 59, tzinfo=UTC)
    assert due_at(work("w", "A", {"year": 2026, "month": 12, "day": 20}, {})) == datetime(
        2026, 12, 20, 0, 0, tzinfo=UTC
    )
    assert due_at(work("w", "A")) is None
    assert due_at(work("w", "A", {"year": 2026, "month": 2, "day": 31})) is None


def test_sync_saves_assignments_with_google_submission_state(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """FR-032: published assignments, Google ka state/late, aur grade sirf jab Google de (BR-09)."""
    user_id = add_user(db, settings)
    course = add_course(db, user_id)
    fake_google.coursework[GCR] = [
        work("w1", "Essay", {"year": 2026, "month": 12, "day": 1}),
        work("w2", "Lab", {"year": 2026, "month": 12, "day": 2}),
        work("w3", "Reading"),
        work("w4", "Draft item", state="DRAFT"),
    ]
    fake_google.submissions[GCR] = [
        submission("w1", "RETURNED", grade=8),
        submission("w2", "CREATED", late=True),
    ]

    sync(db, settings, fake_google, fake_store, user_id)

    rows = stored(db)
    assert set(rows) == {"w1", "w2", "w3"}  # draft kabhi nahi
    assert rows["w1"]["state"] == "RETURNED" and rows["w1"]["assigned_grade"] == 8.0
    assert rows["w2"]["state"] == "CREATED" and rows["w2"]["late"] is True and rows["w2"]["assigned_grade"] is None
    assert rows["w3"]["submission_available"] is False and rows["w3"]["state"] is None and rows["w3"]["due_at"] is None
    assert rows["w1"]["user_id"] == user_id and rows["w1"]["title"] == "Essay" and rows["w1"]["max_points"] == 10.0
    saved_course = db.courses.find_one({"_id": course["_id"]})
    assert saved_course["assignments_status"] == "available"
    assert saved_course["assignments_fetched_at"] is not None
    assert fake_google.submission_calls == [GCR]


def test_assignments_follow_google_changes(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """Agli sync mein state update hota hai aur Classroom se hata assignment yahan se bhi hat jata hai."""
    user_id = add_user(db, settings)
    add_course(db, user_id)
    fake_google.coursework[GCR] = [work("w1", "Essay"), work("w2", "Lab")]
    fake_google.submissions[GCR] = [submission("w1", "CREATED")]
    sync(db, settings, fake_google, fake_store, user_id)

    fake_google.coursework[GCR] = [work("w1", "Essay")]
    fake_google.submissions[GCR] = [submission("w1", "TURNED_IN")]
    db.courses.update_many({}, {"$set": {"last_sync_attempt_at": None}})
    sync(db, settings, fake_google, fake_store, user_id)

    rows = stored(db)
    assert set(rows) == {"w1"}
    assert rows["w1"]["state"] == "TURNED_IN"


def test_refused_submissions_mark_not_available_without_failing_sync(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """Google 403 de to course 'not_available', purana state mit jata hai, aur knowledge-base sync success."""
    user_id = add_user(db, settings)
    course = add_course(db, user_id)
    fake_google.coursework[GCR] = [work("w1", "Essay")]
    fake_google.submissions[GCR] = [submission("w1", "TURNED_IN")]
    sync(db, settings, fake_google, fake_store, user_id)

    fake_google.submissions_error = GoogleError("forbidden", 403)
    results = sync(db, settings, fake_google, fake_store, user_id)

    assert results[0].status == "success"
    row = stored(db)["w1"]
    assert row["submission_available"] is False and row["state"] is None  # purana data current nahi dikhta
    assert db.courses.find_one({"_id": course["_id"]})["assignments_status"] == "not_available"


def test_temporary_submissions_error_keeps_previous_data(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """Quota/5xx par pichla data aur us ka fetched_at qaim; sync phir bhi success."""
    user_id = add_user(db, settings)
    course = add_course(db, user_id)
    fake_google.coursework[GCR] = [work("w1", "Essay")]
    fake_google.submissions[GCR] = [submission("w1", "TURNED_IN")]
    sync(db, settings, fake_google, fake_store, user_id)
    before = db.courses.find_one({"_id": course["_id"]})["assignments_fetched_at"]

    fake_google.submissions_error = GoogleError("rate_limited", 429)
    results = sync(db, settings, fake_google, fake_store, user_id)

    assert results[0].status == "success"
    assert stored(db)["w1"]["state"] == "TURNED_IN"
    after = db.courses.find_one({"_id": course["_id"]})
    assert after["assignments_status"] == "available" and after["assignments_fetched_at"] == before


def test_coursework_is_listed_once_per_sync(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore, monkeypatch
) -> None:
    """Knowledge base aur assignment status dono ek hi courseWork list istemal karte hain."""
    user_id = add_user(db, settings)
    add_course(db, user_id)
    fake_google.coursework[GCR] = [work("w1", "Essay")]
    calls: list[str] = []
    original = fake_google.list_coursework
    monkeypatch.setattr(fake_google, "list_coursework", lambda token, cid: calls.append(cid) or original(token, cid))

    sync(db, settings, fake_google, fake_store, user_id)

    assert calls == [GCR]
    assert db.documents.count_documents({"source_type": "assignment"}) == 1  # indexing bhi chali


def test_hidden_course_assignments_are_not_refreshed(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """Hide class: hidden course sync nahi hota, is liye submissions bhi nahi mangwai jatin."""
    user_id = add_user(db, settings)
    course = add_course(db, user_id)
    db.courses.update_one({"_id": course["_id"]}, {"$set": {"hidden": True}})
    fake_google.coursework[GCR] = [work("w1", "Essay")]

    sync(db, settings, fake_google, fake_store, user_id)

    assert fake_google.submission_calls == []
    assert db.assignments.count_documents({}) == 0


def test_account_deletion_removes_only_that_users_assignments(
    db: Database, settings: Settings, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """FR-004: user ka assignment data mitta hai; doosre user ka nahi."""
    first = add_user(db, settings)
    second = add_user(db, settings, "student2@example.com")
    add_course(db, first)
    add_course(db, second)
    fake_google.coursework[GCR] = [work("w1", "Essay")]
    sync(db, settings, fake_google, fake_store, first)
    sync(db, settings, fake_google, fake_store, second)
    assert db.assignments.count_documents({}) == 2

    delete_knowledge_base(DeletionContext(db=db, user_id=first, vector_store=fake_store))

    assert db.assignments.count_documents({"user_id": first}) == 0
    assert db.assignments.count_documents({"user_id": second}) == 1
