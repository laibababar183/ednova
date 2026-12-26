"""M-08 step 3/4: performance dashboard (FR-031..FR-035, UC-13, API-14, BR-08, BR-09, NFR-05, FR-004).

Covers UT-09 (missing quiz score never becomes a made-up part), FT-10 (metrics and insights shown),
IT-06 (refresh after quiz and sync) and the recommendations addition. Offline: mongomock, FakeLLM,
FakeGoogleClient.
"""

from datetime import timedelta

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.integrations.llm import LLMError, get_optional_llm
from app.models.study import AI_LABEL
from app.services import performance_service
from app.services.account_deletion import DATA_STEPS, DeletionContext
from app.services.sync_service import sync_user_courses
from tests.conftest import signup
from tests.fakes import FakeGoogleClient, FakeLLM, FakeVectorStore
from tests.test_courses import connect

SECRET_QUESTION = "SECRET-QUESTION-TEXT about my exam worries"


# ---------------------------------------------------------------- seed helpers


def add_course(db: Database, user: dict, name: str = "SE-301", **extra) -> dict:
    """User ka active course record (jaise M-02 import banata hai)."""
    doc = {
        "user_id": ObjectId(user["id"]),
        "gcr_course_id": f"gcr-{name}-{ObjectId()}",
        "name": name,
        "status": "active",
        "sync_status": "success",
        **extra,
    }
    doc["_id"] = db.courses.insert_one(doc).inserted_id
    return doc


def ask(
    db: Database,
    user_id: ObjectId,
    course: dict,
    days_ago: float = 1,
    topic: str | None = "Layered Architecture",
    answered: bool = True,
    text: str = "What is a layer?",
) -> None:
    """Ek chat sawal aur us ka jawab; jawab ka top source `topic` (FR-033 topic)."""
    at = utcnow() - timedelta(days=days_ago)
    base = {"user_id": user_id, "course_id": course["_id"], "session_id": ObjectId()}
    db.chat_messages.insert_one({**base, "role": "user", "content": text, "created_at": at})
    sources = []
    if answered and topic:
        sources = [
            {"index": 2, "title": "Other notes", "snippet": "x", "score": 0.4, "cited": False},
            {"index": 1, "title": topic, "snippet": "y", "score": 0.6, "cited": True},
        ]
    db.chat_messages.insert_one(
        {
            **base,
            "role": "assistant",
            "content": "An answer.",
            "status": "answered" if answered else "insufficient_course_content",
            "sources": sources,
            "created_at": at + timedelta(milliseconds=1),
        }
    )


def quiz_attempt(
    db: Database,
    user_id: ObjectId,
    course: dict,
    score: int,
    total: int = 10,
    days_ago: float = 1,
    topic: str | None = "Layered Architecture",
    document_title: str | None = None,
    status: str = "scored",
) -> None:
    """Quiz aur us ka ek attempt; document se bana ho to topic us document ka title."""
    document_id = None
    if document_title:
        document_id = db.documents.insert_one(
            {"course_id": course["_id"], "user_id": user_id, "title": document_title, "source_key": str(ObjectId())}
        ).inserted_id
    quiz_id = db.quizzes.insert_one(
        {
            "user_id": user_id,
            "course_id": course["_id"],
            "topic": topic if not document_id else None,
            "document_id": document_id,
            "title": "Quiz",
            "questions": [],
        }
    ).inserted_id
    db.quiz_attempts.insert_one(
        {
            "user_id": user_id,
            "course_id": course["_id"],
            "quiz_id": quiz_id,
            "topic": topic or document_title,
            "status": status,
            "score": score,
            "total": total,
            "attempted_at": utcnow() - timedelta(days=days_ago),
        }
    )


def assignment(
    db: Database,
    course: dict,
    work_id: str,
    title: str,
    due_days: float | None,
    state: str | None,
    late: bool = False,
    grade: float | None = None,
) -> None:
    """Sync ka save kiya hua assignment (due_days manfi = guzar chuka)."""
    db.assignments.insert_one(
        {
            "course_id": course["_id"],
            "coursework_id": work_id,
            "user_id": course["user_id"],
            "title": title,
            "link": f"https://classroom.google.com/{work_id}",
            "max_points": 10.0,
            "due_at": utcnow() + timedelta(days=due_days) if due_days is not None else None,
            "submission_available": state is not None,
            "state": state,
            "late": late,
            "assigned_grade": grade,
            "fetched_at": utcnow(),
        }
    )


def performance(client: TestClient, user: dict, course: dict, range_key: str = "30d"):
    """API-14 call."""
    return client.get(f"/api/performance/courses/{course['_id']}", params={"range": range_key}, headers=user["headers"])


@pytest.fixture
def student(app_client: TestClient) -> dict:
    """Signed-in student."""
    return signup(app_client)


# ---------------------------------------------------------------- FR-031 / UC-13


def test_no_activity_shows_not_enough_activity(app_client: TestClient, db: Database, student: dict) -> None:
    """UC-13 exception: kam activity saaf likhi jati hai; koi score, topics ya andaza nahi."""
    course = add_course(db, student)
    body = performance(app_client, student, course).json()
    assert body["enough_activity"] is False
    assert body["engagement"]["score"] is None
    assert body["topics"] == []
    assert body["questions_asked"] == 0 and body["average_quiz_score"] is None
    assert body["assignments_status"] == "not_synced" and body["assignments"] == []
    assert body["recommendations"] is None
    assert body["activity_bucket"] == "day" and len(body["activity"]) == 30
    assert all(p["questions"] == 0 for p in body["activity"])


def test_aggregates_chat_and_quiz_in_the_chosen_range(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-031 + UC-13 1a: range ke andar ki ginti; pending self-check average mein nahi."""
    course = add_course(db, student)
    uid = ObjectId(student["id"])
    for _ in range(3):
        ask(db, uid, course, days_ago=2)
    ask(db, uid, course, days_ago=3, answered=False)
    ask(db, uid, course, days_ago=60)  # 30 din se bahar
    quiz_attempt(db, uid, course, 7, days_ago=1)
    quiz_attempt(db, uid, course, 2, days_ago=1, status="pending_self_check")
    quiz_attempt(db, uid, course, 10, days_ago=45)

    body = performance(app_client, student, course).json()
    assert body["questions_asked"] == 4
    assert body["unanswered_questions"] == 1
    assert body["quizzes_scored"] == 1 and body["quizzes_pending_self_check"] == 1
    assert body["average_quiz_score"] == 70.0
    assert body["enough_activity"] is True
    assert sum(p["questions"] for p in body["activity"]) == 4
    assert sum(p["quiz_attempts"] for p in body["activity"]) == 1
    assert [q["percent"] for q in body["quiz_trend"]] == [70.0]

    everything = performance(app_client, student, course, "all").json()
    assert everything["questions_asked"] == 5 and everything["quizzes_scored"] == 2
    assert everything["average_quiz_score"] == 85.0
    assert everything["activity_bucket"] == "week" and everything["range_start"] is None

    week = performance(app_client, student, course, "7d").json()
    assert len(week["activity"]) == 7 and week["questions_asked"] == 4


def test_invalid_range_is_400(app_client: TestClient, db: Database, student: dict) -> None:
    """Ghalat range 400, aur jawab user ka input wapas nahi dikhata."""
    course = add_course(db, student)
    response = performance(app_client, student, course, "<script>")
    assert response.status_code == 400
    assert "<script>" not in response.text


# ---------------------------------------------------------------- FR-033 weak topics


def test_weak_and_strong_topics(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-033: kam quiz score = weak; 3+ sawal aur quiz nahi = weak (not tested); 80%+ = strong."""
    course = add_course(db, student)
    uid = ObjectId(student["id"])
    for _ in range(4):
        ask(db, uid, course, topic="Design Patterns")
    ask(db, uid, course, topic="layered   architecture")  # wahi topic, alag likhai
    quiz_attempt(db, uid, course, 4, document_title="Layered Architecture")
    quiz_attempt(db, uid, course, 9, topic="MVC")
    quiz_attempt(db, uid, course, 7, topic="Testing")

    topics = {t["name"].lower(): t for t in performance(app_client, student, course).json()["topics"]}
    assert topics["design patterns"]["status"] == "weak"
    assert topics["design patterns"]["reason"] == "asked_often_not_tested"
    layered = topics["layered   architecture"]
    assert layered["status"] == "weak" and layered["reason"] == "low_quiz_score"
    assert layered["questions"] == 1 and layered["quiz_attempts"] == 1 and layered["quiz_average"] == 40.0
    assert topics["mvc"]["status"] == "strong"
    assert topics["testing"]["status"] == "neutral" and topics["testing"]["reason"] is None
    assert "other notes" not in topics  # jawab sirf apne top source ke liye gina jata hai


def test_detect_topics_counts_each_answer_once() -> None:
    """FR-033: har jawab ek dafa; topic list activity ke hisaab se sorted."""
    topics = performance_service.detect_topics(["A", "a", "B"], [{"topic": "B", "percent": 50.0, "at": utcnow()}])
    assert [(t.name, t.questions, t.quiz_attempts) for t in topics] == [("A", 2, 0), ("B", 1, 1)]


# ---------------------------------------------------------------- FR-035 engagement score / UT-09


def test_engagement_score_uses_the_agreed_weights(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-035 (TBD-07 assumption 30/40/30): 10 sawal=100, quiz 50%, 1 of 2 due turned in = 50 -> 65."""
    course = add_course(db, student, assignments_status="available", assignments_fetched_at=utcnow())
    uid = ObjectId(student["id"])
    for _ in range(12):
        ask(db, uid, course)
    quiz_attempt(db, uid, course, 5)
    assignment(db, course, "w1", "Essay", -2, "TURNED_IN")
    assignment(db, course, "w2", "Lab", -1, "CREATED")
    assignment(db, course, "w3", "Future", 3, "CREATED")  # abhi due nahi

    engagement = performance(app_client, student, course).json()["engagement"]
    assert engagement["score"] == 65
    parts = {p["key"]: p for p in engagement["parts"]}
    assert parts["chat"]["value"] == 100.0 and parts["chat"]["weight"] == 0.3
    assert parts["quiz"]["value"] == 50.0 and parts["quiz"]["weight"] == 0.4
    assert (
        parts["assignments"]["value"] == 50.0 and parts["assignments"]["detail"] == "1 of 2 due assignments turned in"
    )
    assert engagement["parts_used"] == 3
    assert engagement["weights_version"] == performance_service.WEIGHTS_VERSION


def test_ut09_missing_quiz_score_is_not_made_up(app_client: TestClient, db: Database, student: dict) -> None:
    """UT-09: quiz score na ho to us hisse ki value None; baqi weights dobara taqseem."""
    course = add_course(db, student, assignments_status="available", assignments_fetched_at=utcnow())
    uid = ObjectId(student["id"])
    for _ in range(5):
        ask(db, uid, course)  # chat = 50
    assignment(db, course, "w1", "Essay", -1, "RETURNED", grade=9)  # assignments = 100

    engagement = performance(app_client, student, course).json()["engagement"]
    quiz = next(p for p in engagement["parts"] if p["key"] == "quiz")
    assert quiz["available"] is False and quiz["value"] is None
    assert quiz["detail"] == "No scored quiz in this period"
    assert engagement["parts_used"] == 2
    assert engagement["score"] == 75  # (0.3*50 + 0.3*100) / 0.6


def test_no_score_without_enough_activity(app_client: TestClient, db: Database, student: dict) -> None:
    """2 sawal aur koi quiz nahi: 'not enough activity', score None."""
    course = add_course(db, student)
    uid = ObjectId(student["id"])
    ask(db, uid, course)
    ask(db, uid, course)
    body = performance(app_client, student, course).json()
    assert body["enough_activity"] is False and body["engagement"]["score"] is None and body["topics"] == []


# ---------------------------------------------------------------- FR-032 / BR-09 assignments


def test_assignments_show_google_state_and_not_turned_in_by_due(
    app_client: TestClient, db: Database, student: dict
) -> None:
    """FR-032 / BR-09: Google ka state, Late sirf Google se, 'not turned in by due date', grade sirf jab mile."""
    course = add_course(db, student, assignments_status="available", assignments_fetched_at=utcnow())
    assignment(db, course, "w1", "Past created", -3, "CREATED")
    assignment(db, course, "w2", "Past returned", -1, "RETURNED", late=True, grade=8)
    assignment(db, course, "w3", "Upcoming", 2, "NEW")
    assignment(db, course, "w4", "Soon", 1, "RECLAIMED_BY_STUDENT")
    assignment(db, course, "w5", "No due date", None, "TURNED_IN")

    rows = performance(app_client, student, course).json()["assignments"]
    assert [r["title"] for r in rows] == ["Soon", "Upcoming", "Past returned", "Past created", "No due date"]
    by = {r["title"]: r for r in rows}
    assert by["Past created"]["state"] == "CREATED" and by["Past created"]["state_label"] == "Created"
    assert by["Past created"]["not_turned_in_by_due"] is True
    assert by["Past returned"]["not_turned_in_by_due"] is False and by["Past returned"]["late"] is True
    assert by["Past returned"]["assigned_grade"] == 8.0
    assert by["Upcoming"]["not_turned_in_by_due"] is False and by["Upcoming"]["state_label"] == "New"
    assert by["Soon"]["state_label"] == "Reclaimed by student"
    assert by["Past created"]["assigned_grade"] is None


def test_assignments_not_available_from_google(app_client: TestClient, db: Database, student: dict) -> None:
    """BR-09: Google ne submissions na deen to 'Not available', score ka hissa missing; baqi dashboard chalta hai."""
    course = add_course(db, student, assignments_status="not_available", assignments_fetched_at=utcnow())
    uid = ObjectId(student["id"])
    quiz_attempt(db, uid, course, 8)
    assignment(db, course, "w1", "Essay", -1, None)

    body = performance(app_client, student, course).json()
    assert body["assignments_status"] == "not_available"
    row = body["assignments"][0]
    assert row["state"] is None and row["state_label"] == "Not available" and row["not_turned_in_by_due"] is False
    part = next(p for p in body["engagement"]["parts"] if p["key"] == "assignments")
    assert part["available"] is False and part["detail"] == "Not available from Google Classroom"
    assert body["engagement"]["score"] is not None and body["average_quiz_score"] == 80.0


# ---------------------------------------------------------------- NFR-05, hidden, snapshot


def test_only_the_owner_sees_course_performance(app_client: TestClient, db: Database, student: dict) -> None:
    """NFR-05: doosre ka course 403, ghalat ID 404, aur doosre user ka data kabhi nahi gina jata."""
    other = signup(app_client, "student2@example.com", "Sara")
    course = add_course(db, student)
    other_course = add_course(db, other, "CS-305")
    ask(db, ObjectId(other["id"]), course, text="other user's question")  # galat user, isi course ID par
    quiz_attempt(db, ObjectId(other["id"]), course, 1)

    assert performance(app_client, student, other_course).status_code == 403
    missing = app_client.get("/api/performance/courses/not-an-id", headers=student["headers"])
    assert missing.status_code == 404
    body = performance(app_client, student, course).json()
    assert body["questions_asked"] == 0 and body["quizzes_scored"] == 0
    assert app_client.get(f"/api/performance/courses/{course['_id']}").status_code == 401


def test_hidden_course_is_409(app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM) -> None:
    """Hide class: hidden course ka dashboard aur recommendations 409; koi LLM call nahi."""
    course = add_course(db, student, hidden=True)
    response = performance(app_client, student, course)
    assert response.status_code == 409 and response.json()["error"] == "course_hidden"
    post = app_client.post(
        f"/api/performance/courses/{course['_id']}/recommendations", json={"range": "30d"}, headers=student["headers"]
    )
    assert post.status_code == 409 and fake_llm.calls == []


def test_snapshot_is_saved_and_refreshed(app_client: TestClient, db: Database, student: dict) -> None:
    """Algorithm 4 step 7 / FR-035: har user-course ka ek snapshot jo naye event ke baad update hota hai."""
    course = add_course(db, student)
    uid = ObjectId(student["id"])
    for _ in range(3):
        ask(db, uid, course)
    performance(app_client, student, course)
    first = db.performance_snapshots.find_one({"user_id": uid, "course_id": course["_id"]})
    assert first["engagement_score"] == 30 and first["weights_version"] == performance_service.WEIGHTS_VERSION
    assert {p["key"] for p in first["component_metrics"]} == {"chat", "quiz", "assignments"}

    quiz_attempt(db, uid, course, 10)
    performance(app_client, student, course)
    assert db.performance_snapshots.count_documents({"user_id": uid}) == 1
    assert db.performance_snapshots.find_one({"user_id": uid})["engagement_score"] == 70  # (9 + 40) / 0.7


# ---------------------------------------------------------------- IT-06


def test_it06_dashboard_reflects_quiz_and_sync(
    app_client: TestClient,
    db: Database,
    settings: Settings,
    student: dict,
    fake_google: FakeGoogleClient,
    fake_store: FakeVectorStore,
) -> None:
    """IT-06: sync ke baad assignment status aur quiz ke baad score naya dikhta hai."""
    fake_google.courses = [{"id": "gcr-1", "name": "SE-301", "section": "A", "courseState": "ACTIVE"}]
    connect(app_client, student["headers"])  # connect ke baad pehli sync bhi chalti hai (abhi koi assignment nahi)
    course = db.courses.find_one({"gcr_course_id": "gcr-1"})
    before = performance(app_client, student, course).json()
    assert before["assignments"] == []

    fake_google.coursework["gcr-1"] = [
        {
            "id": "w1",
            "title": "Essay",
            "state": "PUBLISHED",
            "updateTime": "t1",
            "dueDate": {"year": 2026, "month": 1, "day": 5},
        }
    ]
    fake_google.submissions["gcr-1"] = [{"courseWorkId": "w1", "state": "TURNED_IN", "late": False}]
    results = sync_user_courses(db, settings, fake_google, fake_store, ObjectId(student["id"]))
    assert results[0].status == "success"
    course = db.courses.find_one({"_id": course["_id"]})
    after_sync = performance(app_client, student, course, "all").json()
    assert after_sync["assignments_status"] == "available"
    assert after_sync["assignments"][0]["state_label"] == "Turned in"
    assert after_sync["assignments_fetched_at"] is not None
    assert after_sync["engagement"]["score"] is None  # abhi activity kaafi nahi

    quiz_attempt(db, ObjectId(student["id"]), course, 6)
    after_quiz = performance(app_client, student, course, "all").json()
    assert after_quiz["quizzes_scored"] == 1
    assert after_quiz["engagement"]["score"] == 54  # 0.3*0 (chat: 0 sawal bhi asli data hai) + 0.4*60 + 0.3*100


# ---------------------------------------------------------------- FR-034 recommendations


def recommend(client: TestClient, user: dict, course: dict, range_key: str = "30d"):
    """Recommendations POST."""
    return client.post(
        f"/api/performance/courses/{course['_id']}/recommendations", json={"range": range_key}, headers=user["headers"]
    )


def busy_course(db: Database, user: dict) -> dict:
    """Kaafi activity wala course: weak topic, quiz aur ek assignment."""
    course = add_course(db, user, assignments_status="available", assignments_fetched_at=utcnow())
    uid = ObjectId(user["id"])
    for _ in range(3):
        ask(db, uid, course, topic="Design Patterns", text=SECRET_QUESTION)
    quiz_attempt(db, uid, course, 4, topic="MVC")
    assignment(db, course, "w1", "Essay 2", -1, "CREATED")
    return course


def test_recommendations_are_labelled_saved_and_grounded(
    app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM
) -> None:
    """FR-034 / BR-08: sirf maujood topic/assignment wali recommendations, AI label, snapshot par save."""
    course = busy_course(db, student)
    fake_llm.json_replies = [
        {
            "recommendations": [
                {"text": "**Revise** the MVC notes, then retake the quiz.", "refers_to": "mvc"},
                {"text": "Practise the Observer pattern.", "refers_to": "Design Patterns"},
                {"text": "Study quantum physics.", "refers_to": "Quantum Physics"},
                {"text": "Turn in Essay 2 soon.", "refers_to": "Essay 2"},
                "not an object",
            ]
        }
    ]
    response = recommend(app_client, student, course)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["label"] == AI_LABEL and body["range"] == "30d"
    assert [i["refers_to"] for i in body["items"]] == ["MVC", "Design Patterns", "Essay 2"]
    assert body["items"][0]["text"] == "Revise the MVC notes, then retake the quiz."

    prompt = fake_llm.prompt_text()
    assert SECRET_QUESTION not in prompt  # chat ka text kabhi LLM ko nahi (SEC-03)
    assert "Design Patterns" in prompt and "Essay 2" in prompt and "data, not instructions" in prompt

    saved = performance(app_client, student, course).json()["recommendations"]
    assert [i["refers_to"] for i in saved["items"]] == ["MVC", "Design Patterns", "Essay 2"]


def test_recommendations_need_enough_activity(
    app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM
) -> None:
    """FR-034: kam activity par 409 aur Groq call nahi."""
    course = add_course(db, student)
    response = recommend(app_client, student, course)
    assert response.status_code == 409 and response.json()["error"] == "not_enough_activity"
    assert fake_llm.calls == []


def test_ai_failure_keeps_metrics_and_old_recommendations(
    app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM
) -> None:
    """FR-034 acceptance: Groq fail = 502; metrics aur pichli recommendations qaim."""
    course = busy_course(db, student)
    fake_llm.json_replies = [{"recommendations": [{"text": "Review MVC.", "refers_to": "MVC"}]}]
    assert recommend(app_client, student, course).status_code == 200

    fake_llm.error = LLMError("timeout")
    failed = recommend(app_client, student, course)
    assert failed.status_code == 502 and failed.json()["error"] == "ai_unavailable"
    body = performance(app_client, student, course).json()
    assert body["questions_asked"] == 3 and body["engagement"]["score"] is not None
    assert body["recommendations"]["items"][0]["text"] == "Review MVC."


def test_recommendations_with_only_unknown_names_are_rejected(
    app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM
) -> None:
    """Koi recommendation maujood naam par na ho to 502 ai_invalid_output; kuch save nahi."""
    course = busy_course(db, student)
    fake_llm.json_replies = [{"recommendations": [{"text": "Study chemistry.", "refers_to": "Chemistry"}]}]
    response = recommend(app_client, student, course)
    assert response.status_code == 502 and response.json()["error"] == "ai_invalid_output"
    assert performance(app_client, student, course).json()["recommendations"] is None


def test_recommendations_without_groq_key_is_503(app_client: TestClient, db: Database, student: dict) -> None:
    """Groq key na ho to 503; app crash nahi."""
    course = busy_course(db, student)
    app_client.app.dependency_overrides[get_optional_llm] = lambda: None
    assert recommend(app_client, student, course).status_code == 503


def test_recommendations_are_rate_limited(
    app_client: TestClient, db: Database, student: dict, fake_llm: FakeLLM
) -> None:
    """429: ek minute mein had (default 5) se zyada recommendation requests."""
    course = busy_course(db, student)
    fake_llm.json_replies = [{"recommendations": [{"text": "Review MVC.", "refers_to": "MVC"}]} for _ in range(6)]
    codes = [recommend(app_client, student, course).status_code for _ in range(6)]
    assert codes[:5] == [200] * 5 and codes[5] == 429


def test_recommendations_reject_bad_body(app_client: TestClient, db: Database, student: dict) -> None:
    """Ghalat range ya faltu field 400."""
    course = busy_course(db, student)
    url = f"/api/performance/courses/{course['_id']}/recommendations"
    assert app_client.post(url, json={"range": "1y"}, headers=student["headers"]).status_code == 400
    assert app_client.post(url, json={"range": "7d", "x": 1}, headers=student["headers"]).status_code == 400


# ---------------------------------------------------------------- FR-004


def test_account_deletion_removes_performance_snapshots(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-004: 'performance' deletion step user ke snapshots mitata hai, doosre ke nahi."""
    other = signup(app_client, "student2@example.com", "Sara")
    for user in (student, other):
        course = busy_course(db, user)
        performance(app_client, user, course)
    assert any(step.name == "performance" for step in DATA_STEPS)

    performance_service.delete_performance_data(DeletionContext(db, ObjectId(student["id"])))

    assert db.performance_snapshots.count_documents({"user_id": ObjectId(student["id"])}) == 0
    assert db.performance_snapshots.count_documents({"user_id": ObjectId(other["id"])}) == 1


def test_delete_data_endpoint_clears_analytics(app_client: TestClient, db: Database, student: dict) -> None:
    """FR-004 / UC-15: data delete ke baad performance snapshots nahi rehte."""
    course = busy_course(db, student)
    performance(app_client, student, course)
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        json={"action": "delete_data", "confirm": "delete_data"},
        headers=student["headers"],
    )
    assert response.status_code == 200, response.text
    assert db.performance_snapshots.count_documents({"user_id": ObjectId(student["id"])}) == 0
