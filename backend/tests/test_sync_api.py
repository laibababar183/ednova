"""M-03 steps 5-6: sync triggers, API-09, manual "Sync now", scheduler and deletion retry (FR-004, FR-011, FR-012,
UC-08, UC-14, NFR-05). Offline: mongomock, FakeGoogleClient, FakeVectorStore."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from pymongo.database import Database

from app.core.config import Settings
from app.core.db import utcnow
from app.core.errors import ServiceNotConfigured
from app.integrations.google_client import GoogleError, get_google_client, get_optional_google_client
from app.integrations.vector_store import (
    VectorStoreError,
    course_namespace,
    get_optional_vector_store,
    get_vector_store,
)
from app.main import create_app
from app.services import account_deletion
from app.services.account_deletion import DeletionContext, DeletionStep
from app.workers import scheduler as scheduler_module
from app.workers.jobs import run_scheduled_deletion_retry, run_scheduled_sync
from tests.conftest import signup
from tests.fakes import FakeGoogleClient, FakeVectorStore
from tests.test_courses import connect

COURSES = [
    {"id": "gcr-301", "name": "SE-301 Software Architecture", "alternateLink": "https://c/301"},
    {"id": "gcr-305", "name": "CS-305 Algorithms", "alternateLink": "https://c/305"},
]


def with_content(google: FakeGoogleClient) -> None:
    """Dono courses mein alag alag material daalta hai."""
    google.courses = COURSES
    google.materials["gcr-301"] = [
        {"id": "m1", "title": "Layers", "description": "Layered architecture unique301", "updateTime": "t1"}
    ]
    google.materials["gcr-305"] = [
        {"id": "m2", "title": "Graphs", "description": "Dijkstra unique305", "updateTime": "t1"}
    ]


def course_by_name(client: TestClient, headers: dict, prefix: str) -> dict:
    """Course list se naam ke shuru se course nikalta hai."""
    courses = client.get("/api/courses", headers=headers).json()["courses"]
    return next(c for c in courses if c["name"].startswith(prefix))


@pytest.fixture
def connected(app_client: TestClient, fake_google: FakeGoogleClient) -> dict:
    """Signed-in user jis ne Google connect kar liya (initial sync bhi chal chuki)."""
    with_content(fake_google)
    user = signup(app_client)
    assert connect(app_client, user["headers"])["courses"] == "2"
    return user


# ---------------------------------------------------------------- initial sync (API-04, UC-08 trigger)


def test_connect_starts_initial_sync(app_client: TestClient, connected: dict, fake_store: FakeVectorStore) -> None:
    """Connect ke baad courses khud ba khud index ho jate hain, har course apne namespace mein."""
    se = course_by_name(app_client, connected["headers"], "SE-301")
    cs = course_by_name(app_client, connected["headers"], "CS-305")
    assert se["sync_status"] == cs["sync_status"] == "success"
    assert "unique301" in " ".join(fake_store.texts(course_namespace(se["id"])))
    assert "unique305" not in " ".join(fake_store.texts(course_namespace(se["id"])))


def test_connect_without_pinecone_leaves_courses_pending(
    settings: Settings, db: Database, fake_google: FakeGoogleClient
) -> None:
    """Pinecone key na ho to connect phir bhi kamyab; sync baad mein (scheduler) hogi."""
    app = create_app(settings, db=db)
    app.dependency_overrides[get_google_client] = lambda: fake_google
    app.dependency_overrides[get_optional_google_client] = lambda: fake_google
    app.dependency_overrides[get_optional_vector_store] = lambda: None
    client = TestClient(app, follow_redirects=False)
    with_content(fake_google)
    user = signup(client)
    assert connect(client, user["headers"])["status"] == "connected"
    assert {c["sync_status"] for c in client.get("/api/courses", headers=user["headers"]).json()["courses"]} == {
        "pending"
    }


# ---------------------------------------------------------------- API-09 (FR-012, NFR-05)


def test_sync_status_reports_success_and_counts(app_client: TestClient, connected: dict) -> None:
    """API-09: status, aakhri kamyab sync aur documents ki ginti."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    body = app_client.get(f"/api/courses/{course['id']}/sync-status", headers=connected["headers"]).json()
    assert body["status"] == "success"
    assert body["last_successful_sync"] is not None
    assert body["error_category"] is None and body["error_message"] is None
    assert body["documents"] == {"indexed": 1, "failed": 0, "skipped": 0}


def test_failure_is_distinguishable_and_keeps_last_success(
    app_client: TestClient, db: Database, connected: dict, fake_google: FakeGoogleClient
) -> None:
    """FR-012: fail hone par status failed + wajah, lekin aakhri kamyab waqt wahi (BR-05)."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    before = course["last_synced_at"]
    db.courses.update_many({}, {"$set": {"last_sync_attempt_at": utcnow() - timedelta(hours=1)}})
    fake_google.content_error = GoogleError("rate_limited", 429)

    assert app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"]).status_code == 202
    status = app_client.get(f"/api/courses/{course['id']}/sync-status", headers=connected["headers"]).json()
    assert status["status"] == "failed"
    assert status["error_category"] == "google_quota_exceeded"
    assert "try again automatically" in status["error_message"]
    assert status["last_successful_sync"] == before

    listed = course_by_name(app_client, connected["headers"], "SE-301")
    assert listed["sync_error"] == "google_quota_exceeded"
    assert listed["last_synced_at"] == before


def test_sync_status_is_owner_only(app_client: TestClient, connected: dict) -> None:
    """NFR-05: doosre user ka course 403, ghalat ID 404, bina login 401."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    other = signup(app_client, email="student2@example.com", name="Sara")
    assert app_client.get(f"/api/courses/{course['id']}/sync-status", headers=other["headers"]).status_code == 403
    assert app_client.post(f"/api/courses/{course['id']}/sync", headers=other["headers"]).status_code == 403
    assert app_client.get("/api/courses/not-an-id/sync-status", headers=other["headers"]).status_code == 404
    assert app_client.get(f"/api/courses/{course['id']}/sync-status").status_code == 401


# ---------------------------------------------------------------- manual sync (decided addition)


def test_sync_now_picks_up_new_material(
    app_client: TestClient, db: Database, connected: dict, fake_google: FakeGoogleClient, fake_store: FakeVectorStore
) -> None:
    """ "Sync now": naya material foran index ho jata hai (cooldown guzarne ke baad)."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    db.courses.update_many({}, {"$set": {"last_sync_attempt_at": utcnow() - timedelta(minutes=6)}})
    fake_google.announcements["gcr-301"] = [{"id": "a9", "text": "Midterm syllabus unique-new", "updateTime": "t1"}]

    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert response.status_code == 202
    assert response.json()["status"] == "syncing"
    assert "unique-new" in " ".join(fake_store.texts(course_namespace(course["id"])))


def test_sync_now_has_a_cooldown(app_client: TestClient, connected: dict) -> None:
    """5 minute ke andar dobara: 429 aur kitna intezar."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert response.status_code == 429
    body = response.json()
    assert body["error"] == "sync_too_soon"
    assert 0 < body["retry_after_seconds"] <= 5 * 60 + 1


def test_sync_now_while_running_does_not_start_another(
    app_client: TestClient, db: Database, connected: dict, fake_store: FakeVectorStore
) -> None:
    """Sync chal rahi ho (lease) to doosri shuru nahi hoti."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    db.courses.update_many({}, {"$set": {"sync_lease_until": utcnow() + timedelta(minutes=10)}})
    embedded = len(fake_store.embedded_texts)
    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert response.status_code == 202
    assert "already" in response.json()["message"]
    assert len(fake_store.embedded_texts) == embedded


def test_sync_now_needs_an_active_google_connection(app_client: TestClient, db: Database, connected: dict) -> None:
    """Reauth chahiye ho ya disconnect ho to 409 (UC-14: disconnect ke baad sync nahi)."""
    course = course_by_name(app_client, connected["headers"], "SE-301")
    db.google_connections.update_many({}, {"$set": {"status": "reauth_required"}})
    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert (response.status_code, response.json()["error"]) == (409, "google_reauth_required")
    db.google_connections.delete_many({})
    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert (response.status_code, response.json()["error"]) == (409, "google_not_connected")


def test_sync_now_without_pinecone_is_503(app_client: TestClient, connected: dict) -> None:
    """Pinecone configured na ho to 503 service_not_configured (crash nahi)."""

    def not_configured():
        raise ServiceNotConfigured("pinecone")

    app_client.app.dependency_overrides[get_vector_store] = not_configured
    course = course_by_name(app_client, connected["headers"], "SE-301")
    response = app_client.post(f"/api/courses/{course['id']}/sync", headers=connected["headers"])
    assert (response.status_code, response.json()["error"]) == (503, "service_not_configured")


# ---------------------------------------------------------------- deletion (FR-004)


def test_delete_data_removes_course_vectors(
    app_client: TestClient, db: Database, connected: dict, fake_store: FakeVectorStore
) -> None:
    """Delete data: Pinecone namespaces, documents aur sync logs bhi mit jate hain."""
    assert fake_store.namespaces
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        headers=connected["headers"],
        json={"action": "delete_data", "confirm": "delete_data"},
    )
    assert response.status_code == 200
    assert "knowledge_base" in response.json()["deleted"]
    assert fake_store.namespaces == {}
    assert db.documents.count_documents({}) == 0 and db.sync_runs.count_documents({}) == 0


def test_disconnect_keeps_vectors_but_stops_sync(
    app_client: TestClient,
    db: Database,
    connected: dict,
    fake_store: FakeVectorStore,
    fake_google: FakeGoogleClient,
    settings: Settings,
) -> None:
    """UC-14: disconnect data nahi mitata, lekin agli polling cycle us user ko skip karti hai."""
    app_client.request(
        "DELETE",
        "/api/account/data",
        headers=connected["headers"],
        json={"action": "disconnect_google", "confirm": "disconnect_google"},
    )
    assert fake_store.namespaces
    db.courses.update_many({}, {"$set": {"last_sync_attempt_at": None}})
    summary = run_scheduled_sync(db, settings, lambda: fake_google, lambda: fake_store)
    assert summary == {"users": 0, "courses": 0, "failed": 0}


def test_deletion_retry_completes_pending_account_deletion(
    app_client: TestClient, db: Database, connected: dict, fake_store: FakeVectorStore
) -> None:
    """SEC-09: pehli dafa Pinecone down tha (207); retry worker baad mein vectors aur account mita deta hai."""
    fake_store.delete_error = VectorStoreError("unavailable")
    response = app_client.request(
        "DELETE",
        "/api/account/data",
        headers=connected["headers"],
        json={"action": "delete_account", "confirm": "delete_account"},
    )
    assert response.status_code == 207
    assert response.json()["failed"] == ["knowledge_base"]
    assert db.users.find_one({})["status"] == "deletion_pending"

    fake_store.delete_error = None
    assert run_scheduled_deletion_retry(db, lambda: fake_store) == 1
    assert db.users.count_documents({}) == 0
    assert fake_store.namespaces == {}
    assert db.deletion_jobs.find_one({})["status"] == "completed"


def test_deletion_retry_gives_up_after_max_attempts(db: Database, monkeypatch: pytest.MonkeyPatch) -> None:
    """10 koshishon ke baad job 'needs_attention' (error log), baar baar nahi chalta."""

    def broken(ctx: DeletionContext) -> None:
        raise RuntimeError("still down")

    monkeypatch.setattr(account_deletion, "DATA_STEPS", [DeletionStep("broken", broken)])
    db.deletion_jobs.insert_one(
        {"user_id": "u1", "action": "delete_data", "failed_steps": ["broken"], "status": "pending_retry", "attempts": 9}
    )
    assert run_scheduled_deletion_retry(db, lambda: None) == 0
    job = db.deletion_jobs.find_one({})
    assert (job["status"], job["attempts"]) == ("needs_attention", 10)


# ---------------------------------------------------------------- scheduler (FR-011, TBD-01)


def test_scheduled_sync_skips_when_keys_are_missing(db: Database, settings: Settings) -> None:
    """Google/Pinecone keys na hon to tick chup chaap skip (crash nahi)."""

    def missing():
        raise ServiceNotConfigured("google")

    assert run_scheduled_sync(db, settings, missing, FakeVectorStore) is None


def test_scheduler_is_off_in_tests_and_registers_jobs_when_on(settings: Settings, db: Database) -> None:
    """SYNC_ENABLED=false par scheduler nahi; on ho to 5-min sync aur 60-min deletion-retry jobs."""
    app = create_app(settings, db=db)
    assert scheduler_module.start_scheduler(app) is None

    enabled = create_app(Settings(**{**settings.model_dump(), "sync_enabled": True}), db=db)
    scheduler = scheduler_module.start_scheduler(enabled)
    try:
        jobs = {job.id: job for job in scheduler.get_jobs()}
        assert set(jobs) == {"kb_sync", "deletion_retry"}
        assert jobs["kb_sync"].trigger.interval == timedelta(minutes=5)
        assert jobs["deletion_retry"].trigger.interval == timedelta(minutes=60)
    finally:
        scheduler_module.stop_scheduler(scheduler)
    assert not scheduler.running


def test_sync_tick_uses_real_clients_only_when_configured(settings: Settings, db: Database) -> None:
    """Asli tick: test settings mein Google/Pinecone keys nahi, to bina network ke skip."""
    app = create_app(settings, db=db)
    scheduler_module.sync_tick(app)  # koi exception nahi
    scheduler_module.deletion_tick(app)


def test_app_lifespan_starts_and_stops_cleanly(settings: Settings, db: Database) -> None:
    """Server start/stop (lifespan) scheduler ke saath bina error."""
    with TestClient(create_app(settings, db=db)) as client:
        assert client.get("/health").status_code == 200
