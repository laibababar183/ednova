"""Tests for course import, listing and ownership (FR-003, FR-005, BR-02, NFR-05, FT-03, BRT-02)."""

from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import AppError
from app.integrations.google_client import GoogleError
from app.services import course_service
from tests.conftest import signup
from tests.fakes import FakeGoogleClient

SAMPLE_COURSES = [  # Appendix E ke synthetic courses
    {"id": "gcr-301", "name": "SE-301 Software Architecture", "section": "A", "alternateLink": "https://c/301"},
    {"id": "gcr-305", "name": "CS-305 Algorithms", "section": "B"},
    {"id": "gcr-210", "name": "AI-210 Machine Learning"},
]


def connect(client: TestClient, headers: dict) -> dict[str, str]:
    """Google connect ka poora flow chalata hai aur website redirect ke params deta hai."""
    url = client.get("/api/google/connect", headers=headers).json()["url"]
    state = parse_qs(urlparse(url).query)["state"][0]
    response = client.get("/api/google/callback", params={"code": "c", "state": state})
    return {k: v[0] for k, v in parse_qs(urlparse(response.headers["location"]).query).items()}


def test_connect_imports_all_enrolled_courses(app_client: TestClient, fake_google: FakeGoogleClient) -> None:
    """FT-03 / UC-03 step 5: teen enrolled courses wale user ko teeno dikhen, naam ke hisaab se."""
    fake_google.courses = SAMPLE_COURSES
    user = signup(app_client)
    assert connect(app_client, user["headers"])["courses"] == "3"

    response = app_client.get("/api/courses", headers=user["headers"])
    assert response.status_code == 200
    courses = response.json()["courses"]
    assert [c["name"] for c in courses] == [
        "AI-210 Machine Learning",
        "CS-305 Algorithms",
        "SE-301 Software Architecture",
    ]
    first = courses[2]
    assert first["gcr_course_id"] == "gcr-301"
    assert first["alternate_link"] == "https://c/301"
    # API-04/UC-08: connect ke baad initial sync background mein chal chuki (courses khali hain, phir bhi success)
    assert first["sync_status"] == "success"
    assert first["last_synced_at"] is not None
    assert first["sync_error"] is None


def test_course_import_failure_keeps_connection(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient
) -> None:
    """UC-03 exceptions: courses na aa sakein to bhi connection save rahe aur website ko wajah mile."""
    fake_google.list_error = GoogleError("rate_limited", 429)
    user = signup(app_client)
    params = connect(app_client, user["headers"])
    assert params == {"status": "connected", "mode": "connect", "courses": "error"}
    assert db.google_connections.count_documents({"status": "active"}) == 1
    assert db.courses.count_documents({}) == 0


def test_no_courses_is_reported_as_zero(app_client: TestClient) -> None:
    """UC-03 exceptions: koi course na ho to 0 bataya jaye (website ye wajah dikhaye)."""
    user = signup(app_client)
    assert connect(app_client, user["headers"])["courses"] == "0"
    assert app_client.get("/api/courses", headers=user["headers"]).json() == {"courses": []}


def test_reimport_updates_and_hides_removed_courses(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """BR-02: jis course se user nikal gaya wo list se hate; baqi update hon, sync status na badle."""
    fake_google.courses = SAMPLE_COURSES
    user = signup(app_client)
    connect(app_client, user["headers"])
    user_id = ObjectId(user["id"])
    db.courses.update_one({"gcr_course_id": "gcr-301"}, {"$set": {"sync_status": "success"}})

    fake_google.courses = [{**SAMPLE_COURSES[0], "name": "SE-301 Renamed"}, SAMPLE_COURSES[1]]
    assert course_service.import_courses(db, settings, fake_google, user_id) == 2

    courses = app_client.get("/api/courses", headers=user["headers"]).json()["courses"]
    assert {c["name"] for c in courses} == {"SE-301 Renamed", "CS-305 Algorithms"}
    assert next(c for c in courses if c["gcr_course_id"] == "gcr-301")["sync_status"] == "success"
    assert db.courses.find_one({"gcr_course_id": "gcr-210"})["status"] == "inactive"


def test_courses_are_isolated_between_users(app_client: TestClient, fake_google: FakeGoogleClient) -> None:
    """NFR-05: ek user doosre ke courses na dekh sake, list mein bhi aur direct ID se bhi (BRT-02)."""
    fake_google.courses = [SAMPLE_COURSES[0]]
    alice = signup(app_client, email="alice@example.com")
    connect(app_client, alice["headers"])
    alice_course = app_client.get("/api/courses", headers=alice["headers"]).json()["courses"][0]

    bob = signup(app_client, email="bob@example.com")
    assert app_client.get("/api/courses", headers=bob["headers"]).json() == {"courses": []}
    response = app_client.get(f"/api/courses/{alice_course['id']}", headers=bob["headers"])
    assert response.status_code == 403
    assert response.json()["error"] == "course_access_denied"
    assert app_client.get(f"/api/courses/{alice_course['id']}", headers=alice["headers"]).status_code == 200


def test_course_detail_with_bad_id_is_404(app_client: TestClient) -> None:
    """Ghalat format wali course ID par 404."""
    user = signup(app_client)
    assert app_client.get("/api/courses/not-an-id", headers=user["headers"]).status_code == 404


def test_courses_filter_by_sync_status(app_client: TestClient, db: Database, fake_google: FakeGoogleClient) -> None:
    """API-05: optional status filter."""
    fake_google.courses = SAMPLE_COURSES
    user = signup(app_client)
    connect(app_client, user["headers"])
    db.courses.update_one({"gcr_course_id": "gcr-305"}, {"$set": {"sync_status": "failed"}})
    response = app_client.get("/api/courses", params={"status": "failed"}, headers=user["headers"])
    assert [c["gcr_course_id"] for c in response.json()["courses"]] == ["gcr-305"]
    assert app_client.get("/api/courses", params={"status": "bogus"}, headers=user["headers"]).status_code == 400


def test_courses_require_sign_in(app_client: TestClient) -> None:
    """API-05: bina login ke 401."""
    assert app_client.get("/api/courses").status_code == 401


@pytest.mark.parametrize(
    ("kind", "status", "error"),
    [
        ("forbidden", 403, "google_scope_missing"),
        ("rate_limited", 429, "google_quota_exceeded"),
        ("provider_error", 502, "google_unavailable"),
    ],
)
def test_import_maps_google_errors(
    app_client: TestClient,
    db: Database,
    settings: Settings,
    fake_google: FakeGoogleClient,
    kind: str,
    status: int,
    error: str,
) -> None:
    """FR-003: Google ke errors saaf, retry-able messages mein badlen."""
    user = signup(app_client)
    connect(app_client, user["headers"])
    fake_google.list_error = GoogleError(kind)
    with pytest.raises(AppError) as excinfo:
        course_service.import_courses(db, settings, fake_google, ObjectId(user["id"]))
    assert (excinfo.value.status_code, excinfo.value.error) == (status, error)


def test_import_uses_refreshed_token_when_expired(
    app_client: TestClient, db: Database, settings: Settings, fake_google: FakeGoogleClient
) -> None:
    """FR-002 + FR-003: expired token par pehle refresh, phir naye token se courses."""
    user = signup(app_client)
    connect(app_client, user["headers"])
    user_id = ObjectId(user["id"])
    db.google_connections.update_one({"user_id": user_id}, {"$set": {"expires_at": utcnow() - timedelta(minutes=5)}})
    fake_google.access_tokens_seen.clear()
    course_service.import_courses(db, settings, fake_google, user_id)
    assert fake_google.refresh_calls == 1
    assert fake_google.access_tokens_seen[-1].startswith("fake-access")


def test_courses_report_indexed_material_count(
    app_client: TestClient, db: Database, fake_google: FakeGoogleClient
) -> None:
    """FR-027 / Figure 4.17: har course ke sirf indexed materials gine jate hain (ginti backend karta hai, CON-04)."""
    fake_google.courses = SAMPLE_COURSES[:2]
    user = signup(app_client)
    connect(app_client, user["headers"])
    by_gcr = {c["gcr_course_id"]: c["_id"] for c in db.courses.find({})}
    docs = [
        (by_gcr["gcr-301"], "indexed"),
        (by_gcr["gcr-301"], "indexed"),
        (by_gcr["gcr-301"], "unsupported"),
        (by_gcr["gcr-301"], "failed"),
        (by_gcr["gcr-305"], "unsupported"),
    ]
    for n, (course_id, status) in enumerate(docs):
        db.documents.insert_one({"course_id": course_id, "source_key": f"s{n}", "status": status})
    other = signup(app_client, email="bob@example.com")
    db.documents.insert_one({"course_id": ObjectId(), "source_key": "x", "status": "indexed", "user": other["id"]})

    courses = app_client.get("/api/courses", headers=user["headers"]).json()["courses"]
    assert {c["gcr_course_id"]: c["material_count"] for c in courses} == {"gcr-301": 2, "gcr-305": 0}
    detail = app_client.get(f"/api/courses/{by_gcr['gcr-301']}", headers=user["headers"]).json()
    assert detail["material_count"] == 2
