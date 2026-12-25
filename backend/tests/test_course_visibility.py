"""Hide class (user-approved SRS addition): per-user hide/unhide, list filter, sync off, data kept.

Related: FR-005 (course list), FR-010/FR-011 (sync), FR-004 (deletion), BR-02 / NFR-05 (ownership).
"""

from datetime import timedelta

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.integrations.vector_store import course_namespace
from app.workers.jobs import run_scheduled_sync
from tests.conftest import signup
from tests.fakes import FakeGoogleClient, FakeVectorStore
from tests.test_courses import connect

COURSES = [
    {"id": "gcr-301", "name": "SE-301 Software Architecture", "section": "6-B"},
    {"id": "gcr-305", "name": "CS-305 Algorithms", "section": "6-B"},
    {"id": "gcr-306", "name": "CS-305 Algorithms", "section": "7-A"},  # same naam, alag section
]


@pytest.fixture
def connected(app_client: TestClient, fake_google: FakeGoogleClient) -> dict:
    """Signed-in user jis ne Google connect kiya; teeno courses mein ek ek material index ho chuka."""
    fake_google.courses = COURSES
    for course in COURSES:
        fake_google.materials[course["id"]] = [
            {"id": f"m-{course['id']}", "title": "Notes", "description": f"Lecture {course['id']}", "updateTime": "t1"}
        ]
    user = signup(app_client)
    assert connect(app_client, user["headers"])["courses"] == "3"
    return user


def all_courses(client: TestClient, headers: dict) -> list[dict]:
    """Saare courses (hidden bhi), `hidden` flag ke saath."""
    return client.get("/api/courses", params={"include_hidden": "true"}, headers=headers).json()["courses"]


def by_gcr(client: TestClient, headers: dict, gcr_id: str) -> dict:
    """Classroom ID se course nikalta hai."""
    return next(c for c in all_courses(client, headers) if c["gcr_course_id"] == gcr_id)


def visible_ids(client: TestClient, headers: dict) -> list[str]:
    """Default list (dashboard ki main list, sidebar, extension) ke Classroom IDs."""
    return [c["gcr_course_id"] for c in client.get("/api/courses", headers=headers).json()["courses"]]


def test_hide_and_unhide_one_class(app_client: TestClient, connected: dict) -> None:
    """Tile ka "Hide class": default list se nikal jati hai, include_hidden mein flag ke saath; unhide wapas."""
    headers = connected["headers"]
    course = by_gcr(app_client, headers, "gcr-301")
    assert course["hidden"] is False

    response = app_client.patch(f"/api/courses/{course['id']}", json={"hidden": True}, headers=headers)
    assert response.status_code == 200
    assert response.json()["hidden"] is True
    assert "gcr-301" not in visible_ids(app_client, headers)
    assert by_gcr(app_client, headers, "gcr-301")["hidden"] is True
    # Course page seedha link se ab bhi khulta hai (user ki apni class), flag ke saath
    assert app_client.get(f"/api/courses/{course['id']}", headers=headers).json()["hidden"] is True

    response = app_client.patch(f"/api/courses/{course['id']}", json={"hidden": False}, headers=headers)
    assert response.json()["hidden"] is False
    assert "gcr-301" in visible_ids(app_client, headers)


def test_bulk_visibility_from_the_settings_list(app_client: TestClient, connected: dict) -> None:
    """Settings ki checkbox list: ek request mein kai hide aur kai show; jawab mein saare courses."""
    headers = connected["headers"]
    ids = {c["gcr_course_id"]: c["id"] for c in all_courses(app_client, headers)}
    response = app_client.post(
        "/api/courses/visibility", json={"hide": [ids["gcr-305"], ids["gcr-306"]], "show": []}, headers=headers
    )
    assert response.status_code == 200
    assert {c["gcr_course_id"]: c["hidden"] for c in response.json()["courses"]} == {
        "gcr-301": False,
        "gcr-305": True,
        "gcr-306": True,
    }
    assert visible_ids(app_client, headers) == ["gcr-301"]

    app_client.post("/api/courses/visibility", json={"hide": [], "show": [ids["gcr-306"]]}, headers=headers)
    assert sorted(visible_ids(app_client, headers)) == ["gcr-301", "gcr-306"]


def test_bulk_visibility_rejects_bad_input_without_changes(app_client: TestClient, connected: dict) -> None:
    """Ek hi class dono liston mein, ghalat field, ya ghalat ID: 400/404 aur kuch nahi badalta."""
    headers = connected["headers"]
    cid = by_gcr(app_client, headers, "gcr-301")["id"]
    other = by_gcr(app_client, headers, "gcr-305")["id"]
    both = app_client.post("/api/courses/visibility", json={"hide": [cid], "show": [cid]}, headers=headers)
    assert both.status_code == 400
    extra = app_client.post("/api/courses/visibility", json={"hide": [cid], "pin": True}, headers=headers)
    assert extra.status_code == 400
    bad = app_client.post("/api/courses/visibility", json={"hide": [other, "not-an-id"]}, headers=headers)
    assert bad.status_code == 404
    assert not any(c["hidden"] for c in all_courses(app_client, headers))
    assert app_client.patch(f"/api/courses/{cid}", json={"hidden": "maybe"}, headers=headers).status_code == 400


def test_hidden_setting_is_per_user_and_owner_only(
    app_client: TestClient, connected: dict, fake_google: FakeGoogleClient
) -> None:
    """NFR-05: Bob Alice ki class hide nahi kar sakta (akeli ya list mein); Alice ki setting Bob ko nahi dikhti."""
    alice = connected["headers"]
    alice_course = by_gcr(app_client, alice, "gcr-301")
    bob = signup(app_client, email="bob@example.com", name="Bob")["headers"]
    connect(app_client, bob)  # Bob bhi isi Classroom course mein enrolled hai (apna alag record)

    assert app_client.patch(f"/api/courses/{alice_course['id']}", json={"hidden": True}, headers=bob).status_code == 403
    response = app_client.post("/api/courses/visibility", json={"hide": [alice_course["id"]]}, headers=bob)
    assert response.status_code == 403
    assert by_gcr(app_client, alice, "gcr-301")["hidden"] is False

    app_client.patch(f"/api/courses/{alice_course['id']}", json={"hidden": True}, headers=alice)
    assert "gcr-301" in visible_ids(app_client, bob)
    assert by_gcr(app_client, bob, "gcr-301")["hidden"] is False


def test_hide_needs_sign_in(app_client: TestClient, connected: dict) -> None:
    """Bina sign in hide/unhide nahi."""
    cid = by_gcr(app_client, connected["headers"], "gcr-301")["id"]
    assert app_client.patch(f"/api/courses/{cid}", json={"hidden": True}).status_code == 401
    assert app_client.post("/api/courses/visibility", json={"hide": [cid]}).status_code == 401


def test_hidden_class_is_not_synced_and_keeps_its_data(
    app_client: TestClient,
    db: Database,
    connected: dict,
    fake_google: FakeGoogleClient,
    fake_store: FakeVectorStore,
    settings: Settings,
) -> None:
    """Hidden class: scheduler chhor deta hai (Pinecone/Groq kharcha nahi), "Sync now" 409, indexed data rehta hai;
    unhide ke baad agle cycle mein sync dobara chalti hai."""
    headers = connected["headers"]
    course = by_gcr(app_client, headers, "gcr-301")
    namespace = course_namespace(course["id"])
    assert fake_store.texts(namespace) and course["material_count"] == 1
    app_client.patch(f"/api/courses/{course['id']}", json={"hidden": True}, headers=headers)

    fake_google.announcements["gcr-301"] = [{"id": "a1", "text": "New unique-hidden", "updateTime": "t1"}]
    db.courses.update_many({}, {"$set": {"last_sync_attempt_at": utcnow() - timedelta(hours=1)}})
    summary = run_scheduled_sync(db, settings, lambda: fake_google, lambda: fake_store)
    assert summary["courses"] == 2  # sirf do visible
    assert "unique-hidden" not in " ".join(fake_store.texts(namespace))

    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=headers)
    assert response.status_code == 409
    assert response.json()["error"] == "course_hidden"

    hidden = by_gcr(app_client, headers, "gcr-301")
    assert hidden["material_count"] == 1 and fake_store.texts(namespace)  # data nahi mita
    assert db.documents.count_documents({"course_id": ObjectId(hidden["id"])}) == 1

    app_client.patch(f"/api/courses/{course['id']}", json={"hidden": False}, headers=headers)
    summary = run_scheduled_sync(db, settings, lambda: fake_google, lambda: fake_store)
    assert summary["courses"] == 1
    assert "unique-hidden" in " ".join(fake_store.texts(namespace))


def test_course_refresh_from_google_keeps_hidden(
    app_client: TestClient, db: Database, connected: dict, fake_google: FakeGoogleClient
) -> None:
    """Classroom se courses dobara aayen (naam badla) tab bhi hide ki setting wahi rehti hai."""
    headers = connected["headers"]
    cid = by_gcr(app_client, headers, "gcr-301")["id"]
    app_client.patch(f"/api/courses/{cid}", json={"hidden": True}, headers=headers)
    fake_google.courses = [{**COURSES[0], "name": "SE-301 Renamed"}, *COURSES[1:]]
    connect(app_client, headers)
    course = by_gcr(app_client, headers, "gcr-301")
    assert course["name"] == "SE-301 Renamed" and course["hidden"] is True


def test_account_deletion_removes_the_hidden_setting(app_client: TestClient, db: Database, connected: dict) -> None:
    """FR-004: account delete par course records (aur un par hide ki setting) mit jate hain."""
    headers = connected["headers"]
    cid = by_gcr(app_client, headers, "gcr-301")["id"]
    app_client.patch(f"/api/courses/{cid}", json={"hidden": True}, headers=headers)
    assert db.courses.count_documents({"hidden": True}) == 1
    response = app_client.request(
        "DELETE", "/api/account/data", headers=headers, json={"action": "delete_account", "confirm": "delete_account"}
    )
    assert response.status_code == 200
    assert db.courses.count_documents({}) == 0
